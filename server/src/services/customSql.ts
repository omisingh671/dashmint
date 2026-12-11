import prisma from '../lib/prisma.js';
import { compileSqlParameters, type SqlParameters } from '../lib/sqlParameters.js';
import { escapeId, type Connection } from 'mysql2/promise';
import { pagination, readSnapshot } from '../lib/customerMysql.js';
import { acquireRestrictedSqlConnection, RestrictedSqlError, withRestrictedSql, type SqlSourceLocation } from './restrictedSql.js';
import { verifySqlTemplatePin } from './sqlTemplates.js';

export async function verifyCustomSqlSource(dataSourceId: string, rawSql: string, proposed?: SqlSourceLocation, parameters?: SqlParameters, sqlTemplateRevisionId?: string) {
  await verifySqlTemplatePin(dataSourceId, rawSql, parameters, sqlTemplateRevisionId);
  const compiled = compileSqlParameters(rawSql, parameters);
  await withRestrictedSql(dataSourceId, connection => connection.execute({
    sql: `SELECT * FROM (${compiled.sql}) AS __dm_probe LIMIT 0`, values: compiled.values, timeout: 10000
  }), proposed);
}

async function dashboardSource(dashboardId: string) {
  const dashboard = await prisma.dashboard.findUnique({ where: { id: dashboardId }, select: { dataSourceId: true } });
  if (!dashboard?.dataSourceId) throw new RestrictedSqlError('No approved SQL source is connected to this dashboard.');
  return dashboard.dataSourceId;
}

export async function verifyDashboardSql(dashboardId: string, rawSql: string, inputs: Pick<CustomSqlQueryParams, 'parameters' | 'sqlTemplateRevisionId'> = {}) {
  await verifyCustomSqlSource(await dashboardSource(dashboardId), rawSql, undefined, inputs.parameters, inputs.sqlTemplateRevisionId);
}

export class SqlKpiReviewRequired extends Error {}
export class WidgetSortError extends Error {}
export class SqlWidgetFilterError extends Error {}

export type SqlOutputFilter = { output: string } & (
  { kind: 'text'; values: string[] } | { kind: 'date'; from?: string; to?: string }
);

export async function readCustomSqlKpi(dataSourceId: string, rawSql: string, valueField: string, params: CustomSqlQueryParams = {}) {
  await verifySqlTemplatePin(dataSourceId, rawSql, params.parameters, params.sqlTemplateRevisionId);
  const compiled = compileSqlParameters(rawSql, params.parameters, params.parameterValues);
  // Count up to two rows before applying any widget paging or search.
  const [result, fields] = await withRestrictedSql(dataSourceId, connection => connection.execute({
    sql: `SELECT * FROM (${compiled.sql}) AS __dm_scalar LIMIT 2`, values: compiled.values,
    timeout: 10000
  }));
  if (!fields.some(field => field.name === valueField)) {
    throw new SqlKpiReviewRequired('The SQL KPI query does not return its selected value alias. Choose an alias from the SQL result.');
  }
  const rows = result as Record<string, unknown>[];
  if (rows.length > 1) {
    throw new SqlKpiReviewRequired('This SQL KPI returns more than one row. Change the query to return a single value or use a chart or table.');
  }
  return rows;
}

export interface CustomSqlColumn {
  name: string;
  displayName: string;
  type: string;
}

export interface CustomSqlQueryParams {
  sqlTemplateRevisionId?: string;
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  includeTotal?: boolean;
  stableTableSort?: boolean;
  outputFilters?: SqlOutputFilter[];
  boundOutputs?: Pick<SqlOutputFilter, 'output' | 'kind'>[];
  parameters?: SqlParameters;
  parameterValues?: Record<string, unknown>;
}

function fieldTypeToSimpleType(fieldType?: number): string {
  // mysql2 Types constants: DECIMAL=0, TINY=1, SHORT=2, LONG=3, FLOAT=4, DOUBLE=5,
  // TIMESTAMP=7, LONGLONG=8, INT24=9, DATE=10, TIME=11, DATETIME=12, YEAR=13, NEWDECIMAL=246
  if (fieldType === undefined) return 'varchar';
  if ([0, 1, 2, 3, 4, 5, 8, 9, 246].includes(fieldType)) return 'decimal';
  if ([7, 10, 11, 12, 13].includes(fieldType)) return 'datetime';
  return 'varchar';
}

function toDisplayLabel(name: string): string {
  return name
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .split(' ')
    .map(w => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
    .join(' ')
    .trim();
}

/**
 * Safely runs a Super Admin custom SELECT query against the dashboard's connected MySQL DataSource
 * using a READ ONLY connection pool, derived-table pagination, and strict SQL guardrails.
 */
export async function prepareCustomSqlReport(
  dashboardId: string,
  rawSql: string,
  params: CustomSqlQueryParams = {}
) {
  const dataSourceId = await dashboardSource(dashboardId);
  await verifySqlTemplatePin(dataSourceId, rawSql, params.parameters, params.sqlTemplateRevisionId);
  const query = await withRestrictedSql(dataSourceId, connection => buildCustomSqlQuery(connection, rawSql, params));
  return { ...query, dataSourceId, prepared: true, acquireConnection: () => acquireRestrictedSqlConnection(dataSourceId) };
}

async function buildCustomSqlQuery(connection: Pick<Connection, 'execute'>, rawSql: string, params: CustomSqlQueryParams) {
  const { sql: safeSql, values: parameterValues } = compileSqlParameters(rawSql, params.parameters, params.parameterValues);
  const search = (params.search || '').trim();

  // Probe 1 row first (or run directly) to discover exact result columns reliably
  const [probeRows, probeFields] = await connection.execute({
    sql: `SELECT * FROM (${safeSql}) AS __dm_probe LIMIT 1`, values: parameterValues,
    timeout: 10000
  });

  const fieldPackets = (Array.isArray(probeFields) ? probeFields : []) as Array<{
    name?: string;
    columnType?: number;
    type?: number;
  }>;

  const columns: CustomSqlColumn[] = fieldPackets
    .filter(f => f && f.name)
    .map(f => ({
      name: String(f.name),
      displayName: toDisplayLabel(String(f.name)),
      type: fieldTypeToSimpleType(f.columnType ?? f.type)
    }));

  // Fallback column inference from probe row keys if driver omitted field metadata
  if (columns.length === 0 && Array.isArray(probeRows) && probeRows.length > 0) {
    for (const key of Object.keys(probeRows[0] as Record<string, unknown>)) {
      columns.push({ name: key, displayName: toDisplayLabel(key), type: 'varchar' });
    }
  }

  const colNames = new Set(columns.map(c => c.name));
  const queryValues = [...parameterValues];
  const conditions: string[] = [];
  const sqlColumn = (name: string) => `\`__dm_sub\`.${escapeId(name, true)}`;

  for (const filter of params.boundOutputs ?? params.outputFilters ?? []) {
    const packet = fieldPackets.find(field => field.name === filter.output);
    const type = packet?.columnType ?? packet?.type;
    const supportedTypes = filter.kind === 'date' ? [7, 10, 12, 14] : [15, 247, 248, 249, 250, 251, 252, 253, 254];
    if (type === undefined || !supportedTypes.includes(type)) {
      throw new SqlWidgetFilterError(`The SQL result column '${filter.output}' no longer matches its filter binding.`);
    }
  }
  for (const filter of params.outputFilters ?? []) {
    const column = sqlColumn(filter.output);
    if (filter.kind === 'text') {
      conditions.push(`${column} IN (${filter.values.map(() => '?').join(', ')})`);
      queryValues.push(...filter.values);
    } else {
      if (filter.from) { conditions.push(`${column} >= ?`); queryValues.push(filter.from); }
      if (filter.to) { conditions.push(`${column} < DATE_ADD(?, INTERVAL 1 DAY)`); queryValues.push(filter.to); }
    }
  }

  if (search && columns.length > 0) {
    const searchConds = columns.map(c => {
      queryValues.push(`%${search}%`);
      return `CAST(\`__dm_sub\`.\`${c.name.replace(/`/g, '')}\` AS CHAR) LIKE ?`;
    });
    conditions.push(`(${searchConds.join(' OR ')})`);
  }
  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  let orderSql = '';
  if (params.sortBy) {
    if (params.stableTableSort && !colNames.has(params.sortBy)) {
      throw new WidgetSortError('Sort by a column returned by the SQL widget.');
    }
    const dir = params.sortOrder === 'DESC' ? 'DESC' : 'ASC';
    if (colNames.has(params.sortBy)) {
      const primary = sqlColumn(params.sortBy);
      const order = [`${primary} ${dir}`];
      if (params.stableTableSort) order.unshift(`${primary} IS NULL ASC`);
      for (const { name, type } of columns) {
        const column = sqlColumn(name);
        if (type === 'varchar') order.push(`CAST(${column} AS BINARY) ASC`);
        else if (name !== params.sortBy) order.push(`${column} ASC`);
      }
      orderSql = `ORDER BY ${order.join(', ')}`;
    }
  }

  return {
    columns,
    sql: `SELECT * FROM (${safeSql}) AS __dm_sub ${whereSql} ${orderSql}`,
    countSql: `SELECT COUNT(*) AS total FROM (${safeSql}) AS __dm_sub ${whereSql}`,
    values: queryValues,
    timeout: 10000
  };
}

export async function executeCustomSqlReport(
  dashboardId: string,
  rawSql: string,
  params: CustomSqlQueryParams = {}
) {
  const dataSourceId = await dashboardSource(dashboardId);
  await verifySqlTemplatePin(dataSourceId, rawSql, params.parameters, params.sqlTemplateRevisionId);
  return withRestrictedSql(dataSourceId, connection =>
    readSnapshot(connection, () => readCustomSqlRows(connection, rawSql, params)));
}

async function readCustomSqlRows(connection: Connection, rawSql: string, params: CustomSqlQueryParams) {
  const query = await buildCustomSqlQuery(connection, rawSql, params);
  const { page, limit, offset } = pagination(params.page, params.limit, 25);
  const includeTotal = params.includeTotal !== false;

  let totalCount = 0;
  if (includeTotal) {
    const [cntRows] = await connection.execute({
      sql: query.countSql,
      values: query.values,
      timeout: query.timeout
    });
    totalCount = Number((cntRows as Array<{ total?: number }>)[0]?.total || 0);
  }

  const [rows] = await connection.execute({
    sql: `${query.sql} LIMIT ${limit} OFFSET ${offset}`,
    values: query.values,
    timeout: query.timeout
  });

  const data = (Array.isArray(rows) ? rows : []) as Record<string, unknown>[];
  if (!includeTotal) {
    totalCount = data.length;
  }

  return {
    data,
    columns: query.columns,
    totalCount,
    pagination: {
      page,
      limit,
      total: totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / limit))
    }
  };
}
