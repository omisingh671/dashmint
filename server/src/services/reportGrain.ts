import type { Pool, RowDataPacket } from 'mysql2/promise';

interface AggregateColumn {
  table: string;
  field: string;
  function?: string;
}

interface ReportJoin {
  fromTable?: string;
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

const EXACT_INTEGER_TYPES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint']);

function areJoinColumnTypesComparable(from: JoinColumn | undefined, to: JoinColumn | undefined): boolean {
  if (!from || !to) return false;
  if (from.dataType === to.dataType && from.collationName === to.collationName) return true;
  // Integer-to-integer widening (e.g. int FK -> bigint PK) is lossless in MySQL.
  return EXACT_INTEGER_TYPES.has(from.dataType.toLowerCase()) && EXACT_INTEGER_TYPES.has(to.dataType.toLowerCase());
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
  joins: ReportJoin[],
  preAggregatedTables?: Set<string>
) {
  const sensitiveMeasures = columns.filter(column =>
    ['SUM', 'COUNT', 'AVG'].includes(column.function?.toUpperCase() ?? '')
  );
  if (!joins.length || !sensitiveMeasures.length) return;

  // Read MySQL's actual indexes. Schema imports and individual composite-key
  // flags cannot prove that a single join column identifies a row.
  const links = joins.map(join => ({ ...join, fromTable: join.fromTable || baseTable }));
  const tables = [...new Set(links.flatMap(join => [join.fromTable, join.relatedTable]))];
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

  for (const measure of sensitiveMeasures) {
    // A widget can start at any table in the join tree. At every edge, one
    // measure row must match at most one row on the side away from its table.
    const seen = new Set([measure.table]);
    const pending = [measure.table];
    while (pending.length) {
      const table = pending.pop();
      for (const join of links) {
        const forward = join.fromTable === table;
        if (!forward && join.relatedTable !== table) continue;
        const other = forward ? join.relatedTable : join.fromTable;
        if (seen.has(other)) continue;
        const from = keys.get(`${join.fromTable}.${join.fromColumn}`);
        const to = keys.get(`${join.relatedTable}.${join.toColumn}`);
        // Implicit conversions (e.g. string <-> int or mismatched collations) can make distinct values compare as equal.
        const comparable = areJoinColumnTypesComparable(from, to);
        const targetIsUnique = forward
          ? Boolean(to?.uniqueColumn) || Boolean(preAggregatedTables?.has(join.relatedTable))
          : Boolean(from?.uniqueColumn);
        if (!comparable || !targetIsUnique) {
          throw new ReportGrainError(measure, join.relatedTable);
        }
        seen.add(other);
        pending.push(other);
      }
    }
  }
}
