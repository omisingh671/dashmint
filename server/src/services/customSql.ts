import prisma from '../lib/prisma.js';
import { assertSafeReadOnlySelectSql } from '../lib/sqlSafety.js';
import type { Connection } from 'mysql2/promise';
import { acquireRestrictedSqlConnection, RestrictedSqlError, withRestrictedSql, type SqlSourceLocation } from './restrictedSql.js';

export async function verifyCustomSqlSource(dataSourceId: string, rawSql: string, proposed?: SqlSourceLocation) {
  const safeSql = assertSafeReadOnlySelectSql(rawSql);
  await withRestrictedSql(dataSourceId, connection => connection.query({
    sql: `SELECT * FROM (${safeSql}) AS __dm_probe LIMIT 0`, timeout: 10000
  }), proposed);
}

async function dashboardSource(dashboardId: string) {
  const dashboard = await prisma.dashboard.findUnique({ where: { id: dashboardId }, select: { dataSourceId: true } });
  if (!dashboard?.dataSourceId) throw new RestrictedSqlError('No approved SQL source is connected to this dashboard.');
  return dashboard.dataSourceId;
}

export async function verifyDashboardSql(dashboardId: string, rawSql: string) {
  await verifyCustomSqlSource(await dashboardSource(dashboardId), rawSql);
}

export class SqlKpiReviewRequired extends Error {}

export async function readCustomSqlKpi(dataSourceId: string, rawSql: string, valueField: string) {
  const safeSql = assertSafeReadOnlySelectSql(rawSql);
  // Count up to two rows before applying any widget paging or search.
  const [result, fields] = await withRestrictedSql(dataSourceId, connection => connection.query({
    sql: `SELECT * FROM (${safeSql}) AS __dm_scalar LIMIT 2`,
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
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  includeTotal?: boolean;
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
  const query = await withRestrictedSql(dataSourceId, connection => buildCustomSqlQuery(connection, rawSql, params));
  return { ...query, dataSourceId, acquireConnection: () => acquireRestrictedSqlConnection(dataSourceId) };
}

async function buildCustomSqlQuery(connection: Pick<Connection, 'query'>, rawSql: string, params: CustomSqlQueryParams) {
  const safeSql = assertSafeReadOnlySelectSql(rawSql);
  const search = (params.search || '').trim();

  // Probe 1 row first (or run directly) to discover exact result columns reliably
  const [probeRows, probeFields] = await connection.query({
    sql: `SELECT * FROM (${safeSql}) AS __dm_probe LIMIT 1`,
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
  const queryValues: unknown[] = [];
  let whereSql = '';

  if (search && columns.length > 0) {
    const searchConds = columns.map(c => {
      queryValues.push(`%${search}%`);
      return `CAST(\`__dm_sub\`.\`${c.name.replace(/`/g, '')}\` AS CHAR) LIKE ?`;
    });
    whereSql = `WHERE (${searchConds.join(' OR ')})`;
  }

  let orderSql = '';
  if (params.sortBy && colNames.has(params.sortBy)) {
    const dir = params.sortOrder === 'DESC' ? 'DESC' : 'ASC';
    orderSql = `ORDER BY \`__dm_sub\`.\`${params.sortBy.replace(/`/g, '')}\` ${dir}`;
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
  return withRestrictedSql(await dashboardSource(dashboardId), connection => readCustomSqlRows(connection, rawSql, params));
}

async function readCustomSqlRows(connection: Pick<Connection, 'query'>, rawSql: string, params: CustomSqlQueryParams) {
  const query = await buildCustomSqlQuery(connection, rawSql, params);
  const page = Math.max(1, Number(params.page || 1));
  const limit = Math.min(50000, Math.max(1, Number(params.limit || 25)));
  const offset = (page - 1) * limit;
  const includeTotal = params.includeTotal !== false;

  let totalCount = 0;
  if (includeTotal) {
    const [cntRows] = await connection.query({
      sql: query.countSql,
      values: query.values,
      timeout: query.timeout
    });
    totalCount = Number((cntRows as Array<{ total?: number }>)[0]?.total || 0);
  }

  const [rows] = await connection.query({
    sql: `${query.sql} LIMIT ? OFFSET ?`,
    values: [...query.values, limit, offset],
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
