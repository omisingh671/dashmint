import type { Pool as RawPool } from 'mysql2';
import { escapeId } from 'mysql2';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { decrypt } from '../lib/crypto.js';
import { createReadOnlyCustomerPool, pagination, readSnapshot } from '../lib/customerMysql.js';
import { validateReportGrain } from './reportGrain.js';
import { checkMeasureFields, getMeasureRevision, measureAggregation, measureBusinessDate, measureFilters, measureValueSql, ratioExpression, verifyMeasureGrain, MeasureReviewRequired, type MeasureDefinition } from './semanticMeasures.js';
import { completeSnapshotCalendar, planRollingSnapshot, snapshotQuantity, type SnapshotContext } from './rollingSnapshot.js';
import { exactCurrencyCondition, invalidCurrencyCheck, isCurrencyField, requireValidGroupedCurrencies, resolveMoneyScope } from './currencyScope.js';
import { relationKey } from './filterPaths.js';
import { buildRuleSqlCondition, parseDataSourceRuleset, resolveExistsRulesForQuery, resolveRulesetForQuery, validateRequiredGroupBy, type ActiveFilterRule } from './dataSourceRuleset.js';


interface RowFilterInput {
  table: string;
  field: string;
  operator: 'equals' | 'notEquals' | 'in';
  value: string | string[];
}

interface QueryParams {
  asOf?: string;
  snapshotFrom?: string;
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  rowFilters?: RowFilterInput[];
}

class ConnectionPoolManager {
  private pools = new Map<string, { raw: RawPool; promise: Pool }>();
  private pending = new Map<string, Promise<{ raw: RawPool; promise: Pool }>>();

  private async getConnectionPools(dataSourceId: string) {
    const existing = this.pools.get(dataSourceId);
    if (existing) return existing;

    const inflight = this.pending.get(dataSourceId);
    if (inflight) return inflight;

    const initPromise = (async () => {
      const connInfo = await prisma.dataSource.findUnique({
        where: { id: dataSourceId }
      });

      if (!connInfo) {
        throw new Error(`No data source configured for ID ${dataSourceId}`);
      }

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
    })();

    this.pending.set(dataSourceId, initPromise);
    try {
      return await initPromise;
    } finally {
      this.pending.delete(dataSourceId);
    }
  }

  getStats() {
    return {
      activePoolCount: this.pools.size,
      inFlightInits: this.pending.size,
      dataSourceIds: [...this.pools.keys()]
    };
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
      this.pools.delete(dataSourceId);
      await pool.promise.end();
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
  snapshot?: SnapshotContext;
  businessDate?: ReturnType<typeof measureBusinessDate>;
  knownTotal?: number;
  dataSourceId: string;
  sql: string;
  countSql?: string;
  values: unknown[];
  columns: RecordColumn[];
  joinWarnings?: string[];
}

async function getPagedRecords(query: PreparedRecords | null, params: QueryParams) {
  if (!query) return { data: [], totalCount: 0, columns: [] };

  const { limit, offset } = pagination(params.page, params.limit, 10);
  const pool = await dbPoolManager.getPool(query.dataSourceId);
  const connection = await pool.getConnection();
  try {
    return await readSnapshot(connection, async () => {
      let totalCount = query.knownTotal ?? 1;
      if (query.countSql) {
        const [counts] = await connection.query<Array<RowDataPacket & { total: number }>>(query.countSql, query.values);
        totalCount = Number(counts[0]?.total ?? 0);
      }
      const [data] = await connection.query<RowDataPacket[]>(`${query.sql} LIMIT ? OFFSET ?`, [...query.values, limit, offset]);
      return { data, totalCount, columns: query.columns };
    });
  } finally {
    connection.release();
  }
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
      fields: true
    }
  });

  if (!schemaModel) {
    throw new Error(`Table '${tableName}' is not visible or does not exist for this dashboard`);
  }

  const fields = schemaModel.fields.filter(f => f.isVisible);
  const allowedColumns = fields.map(f => f.name);
  if (allowedColumns.length === 0) {
    return null;
  }

  // 2. Validate sortBy parameter to prevent SQL Injection
  const order: string[] = [];
  if (sortBy) {
    if (!allowedColumns.includes(sortBy)) {
      throw new Error(`Invalid sort column '${sortBy}'`);
    }
    order.push(`${escapeId(sortBy, true)} ${sortOrder}`);
  }
  const primaryKey = schemaModel.fields.filter(field => field.isPrimaryKey);
  if (primaryKey.every(field => field.isVisible)) {
    order.push(...primaryKey.map(field => field.name).sort().filter(name => name !== sortBy).map(name => `${escapeId(name, true)} ASC`));
  }
  const orderByClause = order.length ? `ORDER BY ${order.join(', ')}` : '';

  // 3. Construct search + row-level security query safely using parameterized criteria
  const whereParts: string[] = [];
  const queryParams: unknown[] = [];

  for (const rf of params.rowFilters ?? []) {
    if (rf.table !== tableName) continue;
    if (!allowedColumns.includes(rf.field)) {
      throw new Error(`Row-level security column '${rf.table}.${rf.field}' is unavailable`);
    }
    const colSql = escapeId(rf.field, true);
    if (rf.operator === 'in') {
      const vals = Array.isArray(rf.value) ? rf.value : [rf.value];
      if (vals.length === 0) {
        whereParts.push('1 = 0');
      } else {
        whereParts.push(`${colSql} IN (${vals.map(() => '?').join(', ')})`);
        queryParams.push(...vals);
      }
    } else if (rf.operator === 'notEquals') {
      whereParts.push(`(${colSql} IS NULL OR ${colSql} <> ?)`);
      queryParams.push(Array.isArray(rf.value) ? rf.value[0] : rf.value);
    } else {
      whereParts.push(`${colSql} = ?`);
      queryParams.push(Array.isArray(rf.value) ? rf.value[0] : rf.value);
    }
  }

  if (search) {
    // Search across all visible text/string fields in the model
    const searchConditions: string[] = [];
    const searchableFields = fields.filter(f =>
      ['varchar', 'text', 'char', 'string'].some(t => f.type.toLowerCase().includes(t))
    );

    // If no explicit text fields, search all fields
    const fieldsToSearch = searchableFields.length > 0 ? searchableFields : fields;

    for (const field of fieldsToSearch) {
      searchConditions.push(`\`${field.name}\` LIKE ?`);
      queryParams.push(`%${search}%`);
    }

    if (searchConditions.length > 0) {
      whereParts.push(`(${searchConditions.join(' OR ')})`);
    }
  }

  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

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
    columns: fields.map(f => ({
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
  function?: 'SUM' | 'COUNT' | 'COUNT_DISTINCT' | 'AVG' | 'MIN' | 'MAX' | 'NONE';
  measureRevisionId?: string;
}

const reportJoinsSchema = z.array(z.object({
  type: z.unknown(),
  fromTable: z.string().min(1).optional(),
  relatedTable: z.string().min(1),
  fromColumn: z.string().min(1),
  toColumn: z.string().min(1)
}));

const reportFilterOperators = z.enum(['equals', 'contains', 'greaterThan', 'lessThan']);
const reportFiltersSchema = z.array(z.object({
  table: z.string().min(1),
  field: z.string().min(1),
  operator: reportFilterOperators,
  value: z.union([z.string(), z.number().finite(), z.boolean()])
}));

const reportFilterSql = {
  equals: '=',
  contains: 'LIKE',
  greaterThan: '>',
  lessThan: '<'
} satisfies Record<z.infer<typeof reportFilterOperators>, string>;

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
export class ReportJoinReviewRequired extends ReportSourceUnavailable {}
export class ReportFilterReviewRequired extends ReportSourceUnavailable {}

function readReportJoins(joinsJson: string) {
  let input: unknown;
  try {
    input = JSON.parse(joinsJson || '[]');
  } catch {
    throw new ReportJoinReviewRequired('The saved joins are not valid JSON. Review the report joins.');
  }
  const parsed = reportJoinsSchema.safeParse(input);
  if (!parsed.success) {
    const [index] = parsed.error.issues[0].path;
    throw new ReportJoinReviewRequired(
      typeof index === 'number'
        ? `Join ${index + 1} needs a valid source column, target table and target column.`
        : 'The saved joins must be a list. Review the report joins.'
    );
  }
  return parsed.data;
}

function readReportFilters(filtersJson: string) {
  let input: unknown;
  try {
    input = JSON.parse(filtersJson || '[]');
  } catch {
    throw new ReportFilterReviewRequired('The saved filters contain invalid JSON. Review the report filters.');
  }
  const parsed = reportFiltersSchema.safeParse(input);
  if (parsed.success) return parsed.data;

  const [index, field] = parsed.error.issues[0].path;
  if (typeof index !== 'number') {
    throw new ReportFilterReviewRequired('The saved filters must be a list. Review the report filters.');
  }
  const label = `Filter ${index + 1}`;
  if (field === 'operator') {
    throw new ReportFilterReviewRequired(`${label} uses an unsupported operator. Choose equals, contains, greaterThan or lessThan.`);
  }
  if (field === 'value') {
    throw new ReportFilterReviewRequired(`${label} needs a text, numeric or boolean value.`);
  }
  throw new ReportFilterReviewRequired(`${label} needs a valid table and column.`);
}

export async function prepareReportRecords(report: StructuredReport, params: QueryParams): Promise<PreparedRecords | null> {
  const search = params.search || '';
  const sortBy = params.sortBy;
  const sortOrder = params.sortOrder === 'DESC' ? 'DESC' : 'ASC';

  const dashboard = await prisma.dashboard.findUnique({
    where: { id: report.dashboardId },
    select: { dataSourceId: true, dataSource: { select: { currencySymbol: true, rulesetJson: true } } }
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
  const joins = readReportJoins(report.joinsJson);
  const dataSourceRuleset = parseDataSourceRuleset(dashboard.dataSource?.rulesetJson);
  const filters: Array<{ table: string; field: string; operator: 'equals' | 'contains' | 'greaterThan' | 'lessThan' | 'notEquals' | 'isNull' | 'isNotNull' | 'in'; value?: unknown }> = readReportFilters(report.filtersJson);
  const linkedColumns = selectedColumns.filter(column => column.measureRevisionId);
  const linkedColumn = linkedColumns[0];
  let reviewedDefinition: MeasureDefinition | undefined;
  if (linkedColumn?.measureRevisionId) {
    const measure = await getMeasureRevision(dashboard.dataSourceId, linkedColumn.measureRevisionId);
    const definition = measure.definition;
    if (linkedColumns.length > 1 || selectedColumns.some(column => column !== linkedColumn && column.function && column.function !== 'NONE') ||
        report.baseTable !== definition.table || linkedColumn.table !== definition.table || linkedColumn.field !== definition.field ||
        selectedColumns.some(column => column !== linkedColumn && column.table === linkedColumn.table && column.field === linkedColumn.field)) {
      throw new MeasureReviewRequired('Use one reviewed measure on its source field with distinct grouping fields.');
    }
    checkMeasureFields(definition, visibleFields.filter(field => field.schemaModel.name === definition.table));
    if (definition.denominator && !definition.currencyCode && knownFields.some(field => field.schemaModel.name === definition.table && isCurrencyField(field.name))) {
      throw new MeasureReviewRequired('Choose a fixed currency for ratios on a currency-scoped source table.');
    }
    linkedColumn.function = measureAggregation(definition);
    linkedColumn.alias = `${measure.name} · v${measure.revision}`;
    filters.push(...measureFilters(definition));
    reviewedDefinition = definition;
  }

  if (selectedColumns.length === 0) {
    return null;
  }

  // Resolve each join once for SQL, grain validation, row counts and CSV.
  const { baseTable } = report;
  if (!validTables.has(baseTable)) {
    throw new ReportSourceUnavailable(`Invalid base table: ${baseTable}`);
  }
  const joinedTables = new Set([baseTable]);
  const joinWarnings: string[] = [];
  const { dataSourceId } = dashboard;
  if (params.asOf !== undefined && !reviewedDefinition?.rollingSnapshot) throw new MeasureReviewRequired('This report has no rolling inventory measure.');
  if (reviewedDefinition) await verifyMeasureGrain(reviewedDefinition, () => dbPoolManager.getPool(dataSourceId));
  const dateDimension = reviewedDefinition?.rollingSnapshot && selectedColumns.find(col => col !== linkedColumn &&
    col.table === baseTable && col.field === reviewedDefinition?.dateField);
  if (dateDimension && selectedColumns.length !== 2) {
    throw new MeasureReviewRequired('Select only the inventory date and reviewed quantity for a daily trend.');
  }
  if (params.snapshotFrom !== undefined && !dateDimension) {
    throw new MeasureReviewRequired('A snapshot start date requires a daily inventory trend report.');
  }
  const rolling = reviewedDefinition && await planRollingSnapshot(
    reviewedDefinition, knownFields.filter(field => field.schemaModel.name === baseTable), () => dbPoolManager.getPool(dataSourceId), params.asOf,
    dateDimension ? { from: params.snapshotFrom } : undefined
  );
  if (rolling && filters.some(field => field.table === baseTable && field.field === reviewedDefinition?.dateField)) {
    throw new MeasureReviewRequired('Use the report date controls to choose the inventory date or daily trend window.');
  }
  let sqlFrom = rolling?.from ?? `FROM ${escapeId(baseTable, true)}`;
  const rulesetJoinList = joins.map(j => ({
    type: j.type === 'INNER' ? 'INNER' : 'LEFT',
    fromTable: j.fromTable ?? baseTable,
    relatedTable: j.relatedTable
  }));
  const rulesetPlan = resolveRulesetForQuery(dataSourceRuleset, baseTable, rulesetJoinList, validFieldKeys, filters);
  const existsPlan = resolveExistsRulesForQuery(dataSourceRuleset, baseTable, rulesetJoinList, validFieldKeys);
  const rulesetJoinParams: unknown[] = [];
  const resolvedJoins = joins.map((join, index) => {
    const { relatedTable, fromColumn, toColumn } = join;
    const fromTable = join.fromTable ?? baseTable;
    const label = `Join ${index + 1} to '${relatedTable}'`;
    if (!joinedTables.has(fromTable)) {
      throw new ReportJoinReviewRequired(`${label} must use the base table or an earlier join as its source.`);
    }
    if (!validTables.has(relatedTable) || joinedTables.has(relatedTable)) {
      throw new ReportJoinReviewRequired(`${label} needs a visible target table that has not already been joined.`);
    }
    if (!validFieldKeys.has(`${fromTable}.${fromColumn}`) || !validFieldKeys.has(`${relatedTable}.${toColumn}`)) {
      throw new ReportJoinReviewRequired(`${label} references an unavailable field. Select the source and target columns explicitly.`);
    }
    if (!join.fromTable) {
      const alternatives = [...joinedTables].filter(table =>
        table !== baseTable && validFieldKeys.has(`${table}.${fromColumn}`)
      );
      if (alternatives.length) {
        joinWarnings.push(`${label} uses the legacy source '${baseTable}.${fromColumn}'. The column also exists on ${alternatives.join(', ')}. Ask a report author to confirm the source column.`);
      }
    }

    const joinType = join.type === 'INNER' ? 'INNER JOIN' : 'LEFT JOIN';
    let onExtra = '';
    if (joinType === 'LEFT JOIN') {
      for (const rule of rulesetPlan.leftJoinOnFilters.get(relatedTable) ?? []) {
        const built = buildRuleSqlCondition(rule);
        if (!built) continue;
        onExtra += ` AND ${built.sql}`;
        rulesetJoinParams.push(...built.params);
      }
      for (const ex of existsPlan.leftJoinExists.get(relatedTable) ?? []) {
        onExtra += ` AND ${ex.sql}`;
        rulesetJoinParams.push(...ex.params);
      }
    }
    sqlFrom += ` ${joinType} ${escapeId(relatedTable, true)} ON ${escapeId(fromTable, true)}.${escapeId(fromColumn, true)} = ${escapeId(relatedTable, true)}.${escapeId(toColumn, true)}${onExtra}`;
    joinedTables.add(relatedTable);
    return { fromTable, fromColumn, relatedTable, toColumn };
  });
  const queryFieldKeys = new Set(visibleFields.filter(field => joinedTables.has(field.schemaModel.name))
    .map(field => `${field.schemaModel.name}.${field.name}`));
  if (reviewedDefinition?.filterPaths?.length) {
    const joinedEdges = new Set(resolvedJoins.map(({ fromTable, fromColumn, relatedTable, toColumn }) =>
      relationKey({ fromTable, fromColumn, toTable: relatedTable, toColumn })));
    for (const binding of reviewedDefinition.filterPaths) {
      if (filters.some(filter => filter.table === binding.table && filter.field === binding.field) &&
          (binding.direction !== 'forward' || binding.relations.some(relation => !joinedEdges.has(relationKey(relation))))) {
        throw new MeasureReviewRequired('This report filter needs the relationship path approved with the measure.');
      }
    }
  }

  // 2. Validate selected columns and construct SELECT clause
  const selectParts: string[] = [];
  for (const col of selectedColumns) {
    const key = `${col.table}.${col.field}`;
    if (!queryFieldKeys.has(key)) {
      throw new ReportSourceUnavailable(`Unauthorized or invalid column selection: ${key}`);
    }

    if (col.function && col.function !== 'NONE') {
      const func = col.function.toUpperCase();
      if (!['SUM', 'COUNT', 'COUNT_DISTINCT', 'AVG', 'MIN', 'MAX'].includes(func)) {
        throw new Error(`Invalid aggregation function: ${func}`);
      }
      const field = `${escapeId(col.table, true)}.${escapeId(col.field, true)}`;
      const ratio = col === linkedColumn && reviewedDefinition ? ratioExpression(reviewedDefinition) : undefined;
      const valExpr = col === linkedColumn && reviewedDefinition?.expression
        ? measureValueSql(col.table, col.field, reviewedDefinition.expression)
        : field;
      const expression = rolling && col === linkedColumn ? snapshotQuantity(field) :
        ratio ?? (func === 'COUNT_DISTINCT' ? `COUNT(DISTINCT ${field})` : `${func}(${valExpr})`);
      selectParts.push(`${expression} AS ${escapeId(key, true)}`);
    } else {
      // Alias to prevent duplicate name clashes: `orders.id`
      selectParts.push(`\`${col.table}\`.\`${col.field}\` AS \`${col.table}.${col.field}\``);
    }
  }

  await validateReportGrain(() => dbPoolManager.getPool(dataSourceId), baseTable, selectedColumns, resolvedJoins);
  validateRequiredGroupBy(
    dataSourceRuleset,
    selectedColumns.filter(col => !col.function || col.function === 'NONE'),
    selectedColumns.filter(col => col.function && col.function !== 'NONE').map(col => ({
      ...col,
      ...(col === linkedColumn && reviewedDefinition?.expression ? { expression: reviewedDefinition.expression } : {})
    })),
    filters
  );

  // 4. Build WHERE conditions (Default filters + Ruleset active filters + Search)
  const whereConditions: string[] = [];
  const queryParams: unknown[] = [...(rolling?.values ?? []), ...rulesetJoinParams];
  if (reviewedDefinition?.dateField && reviewedDefinition.snapshotDate) {
    const field = `${escapeId(reviewedDefinition.table, true)}.${escapeId(reviewedDefinition.dateField, true)}`;
    whereConditions.push(`${field} >= ? AND ${field} < DATE_ADD(?, INTERVAL 1 DAY)`);
    queryParams.push(reviewedDefinition.snapshotDate, reviewedDefinition.snapshotDate);
  }

  // Add default report filters & measure predicates
  for (const [index, filter] of filters.entries()) {
    const { table, field, operator, value } = filter;
    const key = `${table}.${field}`;
    if (!queryFieldKeys.has(key)) {
      throw new ReportFilterReviewRequired(`Filter ${index + 1} references an unavailable column. Choose a column from the report's joined tables.`);
    }
    if (operator === 'equals' || operator === 'contains' || operator === 'greaterThan' || operator === 'lessThan') {
      whereConditions.push(`${escapeId(table, true)}.${escapeId(field, true)} ${reportFilterSql[operator]} ?`);
      queryParams.push(operator === 'contains' ? `%${value}%` : value);
    } else {
      const built = buildRuleSqlCondition(filter as ActiveFilterRule);
      if (built) {
        whereConditions.push(built.sql);
        queryParams.push(...built.params);
      }
    }
  }

  for (const rule of rulesetPlan.whereFilters) {
    if (!queryFieldKeys.has(`${rule.table}.${rule.field}`)) continue;
    const built = buildRuleSqlCondition(rule);
    if (!built) continue;
    whereConditions.push(built.sql);
    queryParams.push(...built.params);
  }
  for (const rf of params.rowFilters ?? []) {
    if (!joinedTables.has(rf.table)) continue;
    if (!queryFieldKeys.has(`${rf.table}.${rf.field}`)) {
      throw new ReportFilterReviewRequired(`Row-level security column '${rf.table}.${rf.field}' is unavailable.`);
    }
    const built = buildRuleSqlCondition(rf as ActiveFilterRule);
    if (built) {
      whereConditions.push(built.sql);
      queryParams.push(...built.params);
    }
  }
  for (const ex of existsPlan.whereExists) {
    whereConditions.push(ex.sql);
    queryParams.push(...ex.params);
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
      declaredCode: col === linkedColumn ? reviewedDefinition?.currencyCode : undefined,
      rowCurrency: currencyFields.get(col.table),
      sourceCode: dashboard.dataSource?.currencySymbol,
      filters,
      groups: nonAggregateColumns
    });
    if (rolling && col === linkedColumn && scope) throw new MeasureReviewRequired('Use a quantity rather than a currency for a rolling inventory snapshot.');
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
  const order: string[] = [];
  const activeSortBy = sortBy || report.defaultSortColumn;
  const activeSortOrder = sortBy ? sortOrder : (report.defaultSortOrder === 'DESC' ? 'DESC' : 'ASC');

  if (activeSortBy) {
    if (!queryFieldKeys.has(activeSortBy)) {
      if (!sortBy) throw new ReportSourceUnavailable(`The saved sort column is unavailable: ${activeSortBy}`);
      throw new Error(`Invalid sort column: ${activeSortBy}`);
    }
    const isProjected = selectedColumns.some(col => `${col.table}.${col.field}` === activeSortBy);
    if (isProjected) {
      order.push(`${escapeId(activeSortBy, true)} ${activeSortOrder}`);
    } else {
      const [sTable, sField] = activeSortBy.split('.');
      order.push(`${escapeId(sTable, true)}.${escapeId(sField, true)} ${activeSortOrder}`);
    }
  }
  const tieBreakers = hasAggregation ? nonAggregateColumns.map(col => `${col.table}.${col.field}`) :
    [...joinedTables].flatMap(table => {
      const primary = knownFields.filter(field => field.schemaModel.name === table && field.isPrimaryKey);
      return primary.every(field => field.isVisible) ? primary.map(field => `${table}.${field.name}`).sort() : [];
    });
  order.push(...[...new Set(tieBreakers)].filter(key => key !== activeSortBy).map(key => `${escapeId(key)} ASC`));
  const orderByClause = order.length ? `ORDER BY ${order.join(', ')}` : '';

  const countSql = rolling?.daily ? undefined : groupByClause
    ? `SELECT COUNT(*) as total FROM (SELECT 1 ${sqlFrom} ${whereClause} ${groupByClause}) AS subquery`
    : hasAggregation ? undefined : `SELECT COUNT(*) as total ${sqlFrom} ${whereClause}`;

  // 8. Query records
  const selectClause = selectParts.join(', ');
  const groupedSql = `
    SELECT ${selectClause} 
    ${sqlFrom} 
    ${whereClause} 
    ${groupByClause}
  `;
  let recordsSql = `${groupedSql} ${orderByClause}`;
  if (rolling?.daily && dateDimension && linkedColumn) {
    const date = `${dateDimension.table}.${dateDimension.field}`;
    const quantity = `${linkedColumn.table}.${linkedColumn.field}`;
    if (activeSortBy && activeSortBy !== date && activeSortBy !== quantity) {
      throw new MeasureReviewRequired('Sort a daily inventory trend by its date or reviewed quantity.');
    }
    recordsSql = completeSnapshotCalendar(groupedSql, date, quantity, activeSortBy || date, activeSortBy ? activeSortOrder : 'ASC');
    queryParams.unshift(rolling.daily.calendar);
  }

  // Prepare UI columns meta
  const uiColumns = selectedColumns.map(col => {
    const fieldDef = visibleFields.find(f => f.schemaModel.name === col.table && f.name === col.field);
    let displayName = col.alias || (col === dateDimension ? reviewedDefinition?.dateRole : undefined);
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
    knownTotal: rolling?.daily?.days,
    values: queryParams,
    columns: uiColumns,
    ...(rolling && { snapshot: rolling.context }),
    businessDate: measureBusinessDate(reviewedDefinition),
    ...(joinWarnings.length ? { joinWarnings } : {})
  };
}

export async function getReportRecords(report: StructuredReport, params: QueryParams) {
  const query = await prepareReportRecords(report, params);
  const result = await getPagedRecords(query, params);
  return { ...result, snapshot: query?.snapshot, businessDate: query?.businessDate, ...(query?.joinWarnings ? { joinWarnings: query.joinWarnings } : {}) };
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
