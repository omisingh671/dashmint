import type { Pool, RowDataPacket } from 'mysql2/promise';

interface AggregateColumn {
  table: string;
  field: string;
  function?: string;
}

interface ReportJoin {
  relatedTable: string;
  fromColumn: string;
  toColumn: string;
}

interface JoinColumn extends RowDataPacket {
  tableName: string;
  columnName: string;
  dataType: string;
  collationName: string | null;
  uniqueColumn: string | null;
}

export class ReportGrainError extends Error {
  constructor(column: AggregateColumn, joinTable: string) {
    super(`The join with ${joinTable} can repeat rows used by ${column.function}(${column.table}.${column.field}). Remove that join or build the measure in a separate report.`);
    this.name = 'ReportGrainError';
  }
}

export async function validateReportGrain(
  getPool: () => Promise<Pool>,
  baseTable: string,
  columns: AggregateColumn[],
  joins: ReportJoin[]
) {
  const sensitiveMeasures = columns.filter(column =>
    ['SUM', 'COUNT', 'AVG'].includes(column.function?.toUpperCase() ?? '')
  );
  if (!joins.length || !sensitiveMeasures.length) return;

  // Read MySQL's actual indexes. Schema imports and individual composite-key
  // flags cannot prove that a single join column identifies a row.
  const tables = [baseTable, ...joins.map(join => join.relatedTable)];
  const pool = await getPool();
  const [joinColumns] = await pool.query<JoinColumn[]>(
    `SELECT c.TABLE_NAME AS tableName, c.COLUMN_NAME AS columnName, c.DATA_TYPE AS dataType,
            c.COLLATION_NAME AS collationName, u.columnName AS uniqueColumn
     FROM information_schema.COLUMNS c
     LEFT JOIN (
       SELECT TABLE_NAME, MAX(COLUMN_NAME) AS columnName
       FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)
       GROUP BY TABLE_NAME, INDEX_NAME
       HAVING COUNT(*) = 1 AND MAX(NON_UNIQUE) = 0
     ) u ON u.TABLE_NAME = c.TABLE_NAME AND u.columnName = c.COLUMN_NAME
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN (?)`,
    [tables, tables]
  );
  const keys = new Map(joinColumns.map(column => [`${column.tableName}.${column.columnName}`, column]));

  for (const join of joins) {
    const from = keys.get(`${baseTable}.${join.fromColumn}`);
    const to = keys.get(`${join.relatedTable}.${join.toColumn}`);
    // Implicit conversions can make two distinct key values compare as equal.
    const comparable = from && to && from.dataType === to.dataType && from.collationName === to.collationName;
    for (const measure of sensitiveMeasures) {
      const matchingSide = measure.table === join.relatedTable ? from : to;
      if (!comparable || !matchingSide?.uniqueColumn) {
        throw new ReportGrainError(measure, join.relatedTable);
      }
    }
  }
}
