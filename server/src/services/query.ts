import type { Pool as RawPool } from 'mysql2';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import prisma from '../lib/prisma.js';
import { decrypt } from '../lib/crypto.js';
import { createReadOnlyCustomerPool } from '../lib/customerMysql.js';
import { validateReportGrain } from './reportGrain.js';
import { exactCurrencyCondition, invalidCurrencyCheck, isCurrencyField, requireValidGroupedCurrencies, resolveMoneyScope } from './currencyScope.js';


interface QueryParams {
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
}

class ConnectionPoolManager {
  private pools = new Map<string, { raw: RawPool; promise: Pool }>();

  private async getConnectionPools(dataSourceId: string) {
    const existing = this.pools.get(dataSourceId);
    if (existing) return existing;

    const connInfo = await prisma.dataSource.findUnique({
      where: { id: dataSourceId }
    });

    if (!connInfo) {
      throw new Error(`No data source configured for ID ${dataSourceId}`);
    }

    const initialized = this.pools.get(dataSourceId);
    if (initialized) return initialized;

    const raw = createReadOnlyCustomerPool({
      host: connInfo.host,
      port: connInfo.port,
      user: connInfo.username,
      password: decrypt(connInfo.password),
      database: connInfo.database,
      sslEnabled: connInfo.sslEnabled
    });

    const pools = { raw, promise: raw.promise() };
    this.pools.set(dataSourceId, pools);
    return pools;
  }

  async getPool(dataSourceId: string) {
    return (await this.getConnectionPools(dataSourceId)).promise;
  }

  async getRawPool(dataSourceId: string) {
    return (await this.getConnectionPools(dataSourceId)).raw;
  }

  async closePool(dataSourceId: string) {
    const pool = this.pools.get(dataSourceId);
    if (pool) {
      await pool.promise.end();
      this.pools.delete(dataSourceId);
    }
  }

  async clearAll() {
    for (const [id, pool] of this.pools.entries()) {
      await pool.promise.end();
    }
    this.pools.clear();
  }
}

export const dbPoolManager = new ConnectionPoolManager();

interface RecordColumn {
  name: string;
  displayName: string;
  type: string;
  isPrimaryKey?: boolean;
}

interface PreparedRecords {
  dataSourceId: string;
  sql: string;
  countSql?: string;
  values: unknown[];
  columns: RecordColumn[];
}

async function getPagedRecords(query: PreparedRecords | null, params: QueryParams) {
  if (!query) return { data: [], totalCount: 0, columns: [] };

  const page = Math.max(1, Number(params.page || 1));
  const limit = Math.max(1, Number(params.limit || 10));
  const offset = (page - 1) * limit;
  const pool = await dbPoolManager.getPool(query.dataSourceId);

  let totalCount = 1;
  if (query.countSql) {
    const [counts] = await pool.query<Array<RowDataPacket & { total: number }>>(query.countSql, query.values);
    totalCount = Number(counts[0]?.total ?? 0);
  }
  const [data] = await pool.query<RowDataPacket[]>(`${query.sql} LIMIT ? OFFSET ?`, [...query.values, limit, offset]);
  return { data, totalCount, columns: query.columns };
}

/**
 * Fetch records dynamically from a customer database table, applying search, sort, and pagination.
 * It queries details from SchemaModel and SchemaField to validate columns and prevent SQL injection.
 */
export async function prepareTableRecords(
  dashboardId: string,
  tableName: string,
  params: QueryParams
): Promise<PreparedRecords | null> {
  const search = params.search || '';
  const sortBy = params.sortBy;
  const sortOrder = params.sortOrder === 'DESC' ? 'DESC' : 'ASC';

  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { dataSourceId: true }
  });

  if (!dashboard?.dataSourceId) {
    throw new Error(`No data source linked to dashboard '${dashboardId}'`);
  }

  // 1. Fetch schema model and fields from platform database to authenticate visible structures
  const schemaModel = await prisma.schemaModel.findFirst({
    where: {
      dataSourceId: dashboard.dataSourceId,
      name: tableName,
      isVisible: true
    },
    include: {
      fields: {
        where: { isVisible: true }
      }
    }
  });

  if (!schemaModel) {
    throw new Error(`Table '${tableName}' is not visible or does not exist for this dashboard`);
  }

  const allowedColumns = schemaModel.fields.map(f => f.name);
  if (allowedColumns.length === 0) {
    return null;
  }

  // 2. Validate sortBy parameter to prevent SQL Injection
  let orderByClause = '';
  if (sortBy) {
    if (!allowedColumns.includes(sortBy)) {
      throw new Error(`Invalid sort column '${sortBy}'`);
    }
    orderByClause = `ORDER BY \`${sortBy}\` ${sortOrder}`;
  }

  // 3. Construct search query safely using parameterized criteria
  let whereClause = '';
  const queryParams: unknown[] = [];

  if (search) {
    // Search across all visible text/string fields in the model
    const searchConditions: string[] = [];
    const searchableFields = schemaModel.fields.filter(f => 
      ['varchar', 'text', 'char', 'string'].some(t => f.type.toLowerCase().includes(t))
    );

    // If no explicit text fields, search all fields
    const fieldsToSearch = searchableFields.length > 0 ? searchableFields : schemaModel.fields;

    for (const field of fieldsToSearch) {
      searchConditions.push(`\`${field.name}\` LIKE ?`);
      queryParams.push(`%${search}%`);
    }

    if (searchConditions.length > 0) {
      whereClause = `WHERE ${searchConditions.join(' OR ')}`;
    }
  }

  // 4. Retrieve total count
  const countSql = `SELECT COUNT(*) as total FROM \`${tableName}\` ${whereClause}`;
  // 5. Query records
  // We use backticks to wrap table and column names to ensure safe identifier parsing
  const selectColumns = allowedColumns.map(col => `\`${col}\``).join(', ');
  const recordsSql = `
    SELECT ${selectColumns} 
    FROM \`${tableName}\` 
    ${whereClause} 
    ${orderByClause} 
  `;

  return {
    dataSourceId: dashboard.dataSourceId,
    sql: recordsSql,
    countSql,
    values: queryParams,
    columns: schemaModel.fields.map(f => ({
      name: f.name,
      displayName: f.displayName,
      type: f.type,
      isPrimaryKey: f.isPrimaryKey
    }))
  };
}

export async function getTableRecords(dashboardId: string, tableName: string, params: QueryParams) {
  return getPagedRecords(await prepareTableRecords(dashboardId, tableName, params), params);
}

interface ReportColumn {
  table: string;
  field: string;
  alias: string;
  function?: 'SUM' | 'COUNT' | 'AVG' | 'MIN' | 'MAX' | 'NONE';
}

interface ReportJoin {
  type: 'LEFT' | 'INNER';
  relatedTable: string;
  fromColumn: string;
  toColumn: string;
}

interface ReportFilter {
  table: string;
  field: string;
  operator: 'equals' | 'contains' | 'greaterThan' | 'lessThan';
  value: string;
}

/**
 * Executes a dynamically compiled multi-table JOIN SQL statement based on Report metadata.
 * Performs rigorous table and column validation against visible schema definitions to prevent SQL injection.
 */
interface StructuredReport {
  dashboardId: string;
  baseTable: string;
  columnsJson: string;
  joinsJson: string;
  filtersJson: string;
  defaultSortColumn?: string | null;
  defaultSortOrder?: string | null;
}

export class ReportSourceUnavailable extends Error {}

export async function prepareReportRecords(report: StructuredReport, params: QueryParams): Promise<PreparedRecords | null> {
  const search = params.search || '';
  const sortBy = params.sortBy;
  const sortOrder = params.sortOrder === 'DESC' ? 'DESC' : 'ASC';

  const dashboard = await prisma.dashboard.findUnique({
    where: { id: report.dashboardId },
    select: { dataSourceId: true, dataSource: { select: { currencySymbol: true } } }
  });

  if (!dashboard?.dataSourceId) {
    throw new ReportSourceUnavailable(`No data source linked to dashboard '${report.dashboardId}'`);
  }

  // 1. Fetch all visible columns from platform DB to prevent SQL Injection
  const knownFields = await prisma.schemaField.findMany({
    where: {
      schemaModel: {
        dataSourceId: dashboard.dataSourceId,
        isVisible: true
      }
    },
    include: {
      schemaModel: true
    }
  });
  const visibleFields = knownFields.filter(field => field.isVisible);

  // Valid keys: "tableName.columnName"
  const validFieldKeys = new Set(visibleFields.map(f => `${f.schemaModel.name}.${f.name}`));
  
  // Valid tables
  const validTables = new Set(visibleFields.map(f => f.schemaModel.name));

  // Parse configurations
  const selectedColumns: ReportColumn[] = JSON.parse(report.columnsJson || '[]');
  const joins: ReportJoin[] = JSON.parse(report.joinsJson || '[]');
  const filters: ReportFilter[] = JSON.parse(report.filtersJson || '[]');

  if (selectedColumns.length === 0) {
    return null;
  }

  // 2. Validate selected columns and construct SELECT clause
  const selectParts: string[] = [];
  for (const col of selectedColumns) {
    const key = `${col.table}.${col.field}`;
    if (!validFieldKeys.has(key)) {
      throw new ReportSourceUnavailable(`Unauthorized or invalid column selection: ${key}`);
    }

    if (col.function && col.function !== 'NONE') {
      const func = col.function.toUpperCase();
      if (!['SUM', 'COUNT', 'AVG', 'MIN', 'MAX'].includes(func)) {
        throw new Error(`Invalid aggregation function: ${func}`);
      }
      selectParts.push(`${func}(\`${col.table}\`.\`${col.field}\`) AS \`${col.table}.${col.field}\``);
    } else {
      // Alias to prevent duplicate name clashes: `orders.id`
      selectParts.push(`\`${col.table}\`.\`${col.field}\` AS \`${col.table}.${col.field}\``);
    }
  }

  // 3. Build FROM and JOIN clauses
  if (!validTables.has(report.baseTable)) {
    throw new ReportSourceUnavailable(`Invalid base table: ${report.baseTable}`);
  }

  let sqlFrom = `FROM \`${report.baseTable}\``;
  for (const join of joins) {
    if (!validTables.has(join.relatedTable)) {
      throw new ReportSourceUnavailable(`Invalid join table: ${join.relatedTable}`);
    }
    // Validate join fields exist in visible fields
    const baseFieldKey = `${report.baseTable}.${join.fromColumn}`;
    const joinFieldKey = `${join.relatedTable}.${join.toColumn}`;
    if (!validFieldKeys.has(baseFieldKey) || !validFieldKeys.has(joinFieldKey)) {
      throw new ReportSourceUnavailable(`Invalid join condition: ${baseFieldKey} = ${joinFieldKey}`);
    }

    const joinType = join.type === 'INNER' ? 'INNER JOIN' : 'LEFT JOIN';
    sqlFrom += ` ${joinType} \`${join.relatedTable}\` ON \`${report.baseTable}\`.\`${join.fromColumn}\` = \`${join.relatedTable}\`.\`${join.toColumn}\``;
  }

  const { dataSourceId } = dashboard;
  await validateReportGrain(() => dbPoolManager.getPool(dataSourceId), report.baseTable, selectedColumns, joins);

  // 4. Build WHERE conditions (Default filters + Search)
  const whereConditions: string[] = [];
  const queryParams: unknown[] = [];

  // Add default report filters
  for (const filter of filters) {
    const key = `${filter.table}.${filter.field}`;
    if (!validFieldKeys.has(key)) {
      throw new ReportSourceUnavailable(`Invalid filter column: ${key}`);
    }

    const colExpr = `\`${filter.table}\`.\`${filter.field}\``;
    switch (filter.operator) {
      case 'equals':
        whereConditions.push(`${colExpr} = ?`);
        queryParams.push(filter.value);
        break;
      case 'contains':
        whereConditions.push(`${colExpr} LIKE ?`);
        queryParams.push(`%${filter.value}%`);
        break;
      case 'greaterThan':
        whereConditions.push(`${colExpr} > ?`);
        queryParams.push(filter.value);
        break;
      case 'lessThan':
        whereConditions.push(`${colExpr} < ?`);
        queryParams.push(filter.value);
        break;
      default:
        break;
    }
  }

  // Add search filters
  if (search) {
    // Find selected text columns to run search on
    const searchConditions: string[] = [];
    for (const col of selectedColumns) {
      const fieldDef = visibleFields.find(f => f.schemaModel.name === col.table && f.name === col.field);
      if (fieldDef && ['varchar', 'text', 'char', 'string'].some(t => fieldDef.type.toLowerCase().includes(t))) {
        searchConditions.push(`\`${col.table}\`.\`${col.field}\` LIKE ?`);
        queryParams.push(`%${search}%`);
      }
    }

    // Fallback: if no text columns, search all selected columns
    if (searchConditions.length === 0) {
      for (const col of selectedColumns) {
        searchConditions.push(`\`${col.table}\`.\`${col.field}\` LIKE ?`);
        queryParams.push(`%${search}%`);
      }
    }

    if (searchConditions.length > 0) {
      whereConditions.push(`(${searchConditions.join(' OR ')})`);
    }
  }

  const currencyFields = new Map(knownFields.filter(field => isCurrencyField(field.name))
    .map(field => [field.schemaModel.name, { table: field.schemaModel.name, field: field.name, type: field.type }]));
  const nonAggregateColumns = selectedColumns.filter(col => !col.function || col.function === 'NONE');
  const moneyCodes = new Map<ReportColumn, string>();
  const currencyFilters = new Map<string, ReturnType<typeof exactCurrencyCondition>>();
  const groupChecks: ReturnType<typeof invalidCurrencyCheck>[] = [];
  for (const col of selectedColumns) {
    const meta = visibleFields.find(f => f.schemaModel.name === col.table && f.name === col.field);
    const scope = resolveMoneyScope({
      metric: col,
      aggregate: col.function,
      format: meta?.displayFormat,
      rowCurrency: currencyFields.get(col.table),
      sourceCode: dashboard.dataSource?.currencySymbol,
      filters,
      groups: nonAggregateColumns
    });
    if (scope?.code) moneyCodes.set(col, scope.code);
    if (scope?.filter) currencyFilters.set(`${scope.filter.table}.${scope.filter.field}`, exactCurrencyCondition(scope.filter));
    if (scope?.group) groupChecks.push(invalidCurrencyCheck(scope.group, col));
  }
  for (const filter of currencyFilters.values()) {
    whereConditions.push(filter.sql);
    queryParams.push(filter.code);
  }
  const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
  if (groupChecks.length) {
    const pool = await dbPoolManager.getPool(dataSourceId);
    const invalidRows = groupChecks.map(check => `(${check.sql})`).join(' OR ');
    const checks = [...whereConditions, `(${invalidRows})`];
    const [rows] = await pool.query(
      `SELECT 1 ${sqlFrom} WHERE ${checks.join(' AND ')} LIMIT 1`,
      [...queryParams, ...groupChecks.flatMap(check => check.params)]
    );
    requireValidGroupedCurrencies(rows as unknown[]);
  }

  // 5. Build GROUP BY clause if there are aggregate columns
  let groupByClause = '';
  const hasAggregation = selectedColumns.some(col => col.function && col.function !== 'NONE');
  if (hasAggregation) {
    const nonAggregateFields = nonAggregateColumns
      .map(col => `\`${col.table}\`.\`${col.field}\``);
    if (nonAggregateFields.length > 0) {
      groupByClause = `GROUP BY ${nonAggregateFields.join(', ')}`;
    }
  }

  // 6. Build ORDER BY sorting safely (with default fallback)
  let orderByClause = '';
  const activeSortBy = sortBy || report.defaultSortColumn;
  const activeSortOrder = sortBy ? sortOrder : (report.defaultSortOrder === 'DESC' ? 'DESC' : 'ASC');

  if (activeSortBy) {
    if (!validFieldKeys.has(activeSortBy)) {
      if (!sortBy) throw new ReportSourceUnavailable(`The saved sort column is unavailable: ${activeSortBy}`);
      throw new Error(`Invalid sort column: ${activeSortBy}`);
    }
    const isProjected = selectedColumns.some(col => `${col.table}.${col.field}` === activeSortBy);
    if (isProjected) {
      orderByClause = `ORDER BY \`${activeSortBy}\` ${activeSortOrder}`;
    } else {
      const [sTable, sField] = activeSortBy.split('.');
      orderByClause = `ORDER BY \`${sTable}\`.\`${sField}\` ${activeSortOrder}`;
    }
  }

  const countSql = groupByClause
    ? `SELECT COUNT(*) as total FROM (SELECT 1 ${sqlFrom} ${whereClause} ${groupByClause}) AS subquery`
    : hasAggregation ? undefined : `SELECT COUNT(*) as total ${sqlFrom} ${whereClause}`;

  // 8. Query records
  const selectClause = selectParts.join(', ');
  const recordsSql = `
    SELECT ${selectClause} 
    ${sqlFrom} 
    ${whereClause} 
    ${groupByClause}
    ${orderByClause} 
  `;

  // Prepare UI columns meta
  const uiColumns = selectedColumns.map(col => {
    const fieldDef = visibleFields.find(f => f.schemaModel.name === col.table && f.name === col.field);
    let displayName = col.alias;
    if (!displayName) {
      const baseName = formatDisplayName(`${col.table} ${col.field}`);
      displayName = col.function && col.function !== 'NONE'
        ? `${col.function}(${baseName})`
        : baseName;
    }
    return {
      name: `${col.table}.${col.field}`, // alias name matching row key
      displayName: moneyCodes.has(col) ? `${displayName} (${moneyCodes.get(col)})` : displayName,
      type: fieldDef?.type || 'varchar',
      isPrimaryKey: fieldDef?.isPrimaryKey || false,
      function: col.function || 'NONE'
    };
  });

  return {
    dataSourceId,
    sql: recordsSql,
    countSql,
    values: queryParams,
    columns: uiColumns
  };
}

export async function getReportRecords(report: StructuredReport, params: QueryParams) {
  return getPagedRecords(await prepareReportRecords(report, params), params);
}

function formatDisplayName(name: string): string {
  if (!name) return '';
  return name
    .replace(/_/g, ' ')                        // Replace all underscores with spaces
    .replace(/([a-z])([A-Z])/g, '$1 $2')       // Insert space between lowercase and uppercase letters (camelCase)
    .replace(/\s+/g, ' ')                      // Collapse multiple spaces to single space
    .split(' ')                                // Split by spaces
    .map(word => word.charAt(0).toUpperCase() + word.slice(1)) // Capitalize each word
    .join(' ')                                 // Join back with spaces
    .trim();
}
