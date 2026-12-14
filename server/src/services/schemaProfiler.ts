import type { RowDataPacket } from 'mysql2';
import { escapeId } from 'mysql2/promise';
import prisma from '../lib/prisma.js';
import { dbPoolManager } from './query.js';

export interface SingleTableColumnProfile {
  field: string;
  label: string;
  nulls: number;
  distinct: number;
  min?: string;
  max?: string;
  invalidDates?: number;
}

export interface SingleTableProfile {
  sampled: number;
  method: string;
  columnLimit: number;
  rowLimit: number;
  columns: SingleTableColumnProfile[];
}

export interface QualityFinding {
  severity: 'info' | 'warning';
  table?: string;
  title: string;
  detail: string;
}

export interface TableQualitySummary {
  name: string;
  displayName: string;
  totalRows: number;
  activeRows: number;
  softDeletedRows: number;
  softDeleteField: string | null;
  freshnessAt: string | null;
  highNullColumns: Array<{ field: string; label: string; nullPercent: number }>;
  zeroDateColumns: Array<{ field: string; label: string; count: number }>;
  statusBreakdown: Array<{ value: string; count: number }>;
}

export interface OrphanRelationSummary {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  orphanCount: number;
  sampledCount: number;
}

export interface DataSourceQualitySummary {
  dataSourceId: string;
  database: string;
  scannedAt: string;
  cached: boolean;
  tableCount: number;
  profiledTableCount: number;
  relationCheckCount: number;
  findings: QualityFinding[];
  tables: TableQualitySummary[];
  orphanRelations: OrphanRelationSummary[];
}

interface ModelFieldShape {
  name: string;
  displayName: string;
  type: string;
  isPrimaryKey: boolean;
  isVisible: boolean;
  semanticRole: string;
}

interface ModelShape {
  name: string;
  displayName: string;
  fields: ModelFieldShape[];
}

const QUALITY_CACHE_TTL_MS = 2 * 60 * 1000;
const qualitySummaryCache = new Map<string, { summary: DataSourceQualitySummary; expiresAt: number }>();

export function resetQualityProfilerCache() {
  qualitySummaryCache.clear();
}

function isBooleanField(f: ModelFieldShape): boolean {
  const lt = f.type.toLowerCase();
  const ln = f.name.toLowerCase();
  return lt === 'boolean' || lt === 'tinyint' || ln.startsWith('is_') || ln.startsWith('has_') || /^is[A-Z]/.test(f.name);
}

function findSoftDeleteField(fields: ModelFieldShape[]): ModelFieldShape | null {
  return (
    fields.find(f => {
      const norm = f.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
      return (
        (/^(date|timestamp)/i.test(f.type) && norm === 'deleted_at') ||
        (isBooleanField(f) && (norm === 'is_deleted' || norm === 'deleted' || norm === 'is_disabled'))
      );
    }) || null
  );
}

function isNoiseOrAuditTable(name: string): boolean {
  const ln = name.toLowerCase();
  return (
    /(?:_audit|_log|_logs|_history|_outbox|_token|_session|_queue|auditlog|auditlogs|outbox|changelog|batchmapping|mappings?|migrations?)$/i.test(ln) ||
    /(?:^|_)(?:audit|logs?|history|queue|outbox|sessions?|tokens?|mappings?)(?:_|$)/i.test(ln)
  );
}

export async function profileSingleTable(
  dataSourceId: string,
  model: ModelShape
): Promise<SingleTableProfile> {
  const columns = model.fields.filter(field => field.isVisible).slice(0, 16);
  const keys = model.fields.filter(field => field.isPrimaryKey);
  const ordered = keys.length > 0 && keys.every(field => field.isVisible);
  const order = ordered ? `ORDER BY ${keys.map(field => escapeId(field.name, true)).join(', ')}` : '';

  const metrics = columns.flatMap((column, index) => {
    const field = escapeId(column.name, true);
    const expressions = [`COUNT(${field}) AS known_${index}`, `COUNT(DISTINCT ${field}) AS distinct_${index}`];
    if (/^(tinyint|smallint|mediumint|int|bigint|decimal|numeric|float|double|real)/i.test(column.type)) {
      expressions.push(`CAST(MIN(${field}) AS CHAR) AS min_${index}`, `CAST(MAX(${field}) AS CHAR) AS max_${index}`);
    }
    if (/^(date|timestamp)/i.test(column.type)) {
      expressions.push(`COUNT(CASE WHEN LEFT(CAST(${field} AS CHAR), 10) = '0000-00-00' THEN 1 END) AS invalid_${index}`);
    }
    return expressions;
  });

  const pool = await dbPoolManager.getPool(dataSourceId);
  const project = columns.map(field => escapeId(field.name, true)).join(', ');
  const [rows] = await pool.query<RowDataPacket[]>({
    sql: `SELECT /*+ MAX_EXECUTION_TIME(3000) */ COUNT(*) AS sampled, ${metrics.join(', ')}
          FROM (SELECT ${project} FROM ${escapeId(model.name, true)} ${order} LIMIT 1000) AS sample_rows`,
    timeout: 4000
  });
  const result = rows[0];
  return {
    sampled: Number(result.sampled),
    method: ordered ? 'primary key order' : 'source row order',
    columnLimit: 16,
    rowLimit: 1000,
    columns: columns.map((column, index) => ({
      field: column.name,
      label: column.displayName,
      nulls: Number(result.sampled) - Number(result[`known_${index}`]),
      distinct: Number(result[`distinct_${index}`]),
      min: result[`min_${index}`] ?? undefined,
      max: result[`max_${index}`] ?? undefined,
      invalidDates: result[`invalid_${index}`] !== undefined ? Number(result[`invalid_${index}`]) : undefined
    }))
  };
}

/**
 * Runs a bounded database-wide quality profile across visible tables and relations,
 * surfacing soft-delete counts, NULL/zero-date risks, orphan FKs, and freshness.
 */
export async function profileDataSourceQuality(
  dashboardId: string,
  options: { refresh?: boolean } = {}
): Promise<DataSourceQualitySummary> {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: {
      dataSourceId: true,
      dataSource: {
        select: {
          id: true,
          database: true,
          models: {
            where: { isVisible: true },
            include: { fields: { where: { isVisible: true }, orderBy: [{ isPrimaryKey: 'desc' }, { name: 'asc' }] } },
            orderBy: { name: 'asc' }
          },
          relations: true
        }
      }
    }
  });

  if (!dashboard?.dataSource) {
    throw new Error('Connect a data source first.');
  }

  const ds = dashboard.dataSource;
  if (!options.refresh) {
    const cached = qualitySummaryCache.get(ds.id);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.summary, cached: true };
    }
  }

  const pool = await dbPoolManager.getPool(ds.id);
  const visibleModels = ds.models as ModelShape[];
  const candidateModels = visibleModels.filter(m => !isNoiseOrAuditTable(m.name)).slice(0, 15);
  const deadline = Date.now() + 6000;

  const tables: TableQualitySummary[] = [];
  const findings: QualityFinding[] = [];
  const orphanRelations: OrphanRelationSummary[] = [];

  for (const model of candidateModels) {
    if (Date.now() > deadline) break;
    const tableId = escapeId(model.name, true);
    const softDelete = findSoftDeleteField(model.fields);
    const activeExpr = softDelete
      ? isBooleanField(softDelete)
        ? `COUNT(CASE WHEN ${escapeId(softDelete.name, true)} = 0 OR ${escapeId(softDelete.name, true)} IS NULL THEN 1 END)`
        : `COUNT(CASE WHEN ${escapeId(softDelete.name, true)} IS NULL THEN 1 END)`
      : 'COUNT(*)';

    const freshnessCol =
      model.fields.find(f => /^(date|timestamp)/i.test(f.type) && /created|updated|issued/i.test(f.name) && !/deleted/i.test(f.name)) ||
      model.fields.find(f => /^(date|timestamp)/i.test(f.type) && !/deleted/i.test(f.name));
    const freshnessExpr = freshnessCol
      ? `CAST(MAX(${escapeId(freshnessCol.name, true)}) AS CHAR) AS latest_at`
      : 'NULL AS latest_at';

    try {
      const [countRows] = await pool.query<RowDataPacket[]>({
        sql: `SELECT /*+ MAX_EXECUTION_TIME(1500) */ COUNT(*) AS totalRows, ${activeExpr} AS activeRows, ${freshnessExpr} FROM ${tableId}`,
        timeout: 2000
      });
      const totalRows = Number(countRows[0]?.totalRows ?? 0);
      const activeRows = Number(countRows[0]?.activeRows ?? totalRows);
      const softDeletedRows = Math.max(0, totalRows - activeRows);
      const freshnessAt = countRows[0]?.latest_at ? String(countRows[0].latest_at) : null;

      const sampleCols = model.fields.filter(f => !f.isPrimaryKey).slice(0, 12);
      const highNullColumns: TableQualitySummary['highNullColumns'] = [];
      const zeroDateColumns: TableQualitySummary['zeroDateColumns'] = [];

      if (totalRows > 0 && sampleCols.length > 0 && Date.now() < deadline) {
        const exprs = sampleCols.flatMap((col, idx) => {
          const cid = escapeId(col.name, true);
          const list = [`COUNT(${cid}) AS known_${idx}`];
          if (/^(date|timestamp)/i.test(col.type)) {
            list.push(`COUNT(CASE WHEN LEFT(CAST(${cid} AS CHAR), 10) = '0000-00-00' THEN 1 END) AS invalid_${idx}`);
          }
          return list;
        });
        const project = sampleCols.map(c => escapeId(c.name, true)).join(', ');
        const whereActive =
          softDelete && !isBooleanField(softDelete) ? `WHERE ${escapeId(softDelete.name, true)} IS NULL` : '';
        const [sampleRows] = await pool.query<RowDataPacket[]>({
          sql: `SELECT /*+ MAX_EXECUTION_TIME(1500) */ COUNT(*) AS sampled, ${exprs.join(', ')}
                FROM (SELECT ${project} FROM ${tableId} ${whereActive} LIMIT 500) AS s`,
          timeout: 2000
        });
        const sampled = Number(sampleRows[0]?.sampled ?? 0);
        if (sampled > 0) {
          sampleCols.forEach((col, idx) => {
            if (softDelete && col.name === softDelete.name) return;
            const known = Number(sampleRows[0]?.[`known_${idx}`] ?? sampled);
            const nullPct = Math.round(((sampled - known) / sampled) * 100);
            if (nullPct >= 50) {
              highNullColumns.push({ field: col.name, label: col.displayName, nullPercent: nullPct });
            }
            const invalid = Number(sampleRows[0]?.[`invalid_${idx}`] ?? 0);
            if (invalid > 0) {
              zeroDateColumns.push({ field: col.name, label: col.displayName, count: invalid });
            }
          });
        }
      }

      const statusBreakdown: TableQualitySummary['statusBreakdown'] = [];
      const statusCol = model.fields.find(f => f.name.toLowerCase() === 'status' && !f.isPrimaryKey);
      if (statusCol && activeRows > 0 && Date.now() < deadline) {
        const whereActive =
          softDelete && !isBooleanField(softDelete) ? `WHERE ${escapeId(softDelete.name, true)} IS NULL` : '';
        const [stRows] = await pool.query<RowDataPacket[]>({
          sql: `SELECT /*+ MAX_EXECUTION_TIME(1200) */ ${escapeId(statusCol.name, true)} AS val, COUNT(*) AS cnt
                FROM ${tableId} ${whereActive} GROUP BY val ORDER BY cnt DESC LIMIT 5`,
          timeout: 1800
        });
        for (const r of stRows) {
          if (r.val !== null && r.val !== '') {
            statusBreakdown.push({ value: String(r.val), count: Number(r.cnt) });
          }
        }
      }

      tables.push({
        name: model.name,
        displayName: model.displayName,
        totalRows,
        activeRows,
        softDeletedRows,
        softDeleteField: softDelete?.name ?? null,
        freshnessAt,
        highNullColumns,
        zeroDateColumns,
        statusBreakdown
      });

      if (softDeletedRows > 0 && softDelete) {
        findings.push({
          severity: 'info',
          table: model.name,
          title: `${model.displayName}: ${softDeletedRows.toLocaleString()} soft-deleted rows detected`,
          detail: `${activeRows.toLocaleString()} of ${totalRows.toLocaleString()} rows are active (${softDelete.name} is NULL). DashMint excludes soft-deleted rows by default in auto-generated visuals.`
        });
      }
      if (zeroDateColumns.length > 0) {
        findings.push({
          severity: 'warning',
          table: model.name,
          title: `${model.displayName}: zero dates (0000-00-00) found`,
          detail: `Affected columns in sample: ${zeroDateColumns.map(z => `${z.label} (${z.count})`).join(', ')}.`
        });
      }
      if (highNullColumns.length > 0) {
        findings.push({
          severity: 'warning',
          table: model.name,
          title: `${model.displayName}: sparse columns (>=50% NULL)`,
          detail: `${highNullColumns.map(c => `${c.label} (${c.nullPercent}% NULL)`).join(', ')} — avoid using these as required grouping dimensions.`
        });
      }
    } catch {
      // Skip tables that exceed the per-table budget cleanly
    }
  }

  const visibleTableMap = new Map(visibleModels.map(m => [m.name, m]));
  let relationCheckCount = 0;
  for (const rel of ds.relations.slice(0, 8)) {
    if (Date.now() > deadline) break;
    const fromM = visibleTableMap.get(rel.fromTable);
    const toM = visibleTableMap.get(rel.toTable);
    if (
      !fromM?.fields.some(f => f.name === rel.fromColumn) ||
      !toM?.fields.some(f => f.name === rel.toColumn)
    ) {
      continue;
    }
    relationCheckCount++;
    try {
      const [rows] = await pool.query<RowDataPacket[]>({
        sql: `SELECT /*+ MAX_EXECUTION_TIME(1200) */ COUNT(*) AS sampledCount,
                     COUNT(CASE WHEN p.${escapeId(rel.toColumn, true)} IS NULL THEN 1 END) AS orphanCount
              FROM (SELECT ${escapeId(rel.fromColumn, true)} AS fk FROM ${escapeId(rel.fromTable, true)}
                    WHERE ${escapeId(rel.fromColumn, true)} IS NOT NULL LIMIT 500) AS c
              LEFT JOIN ${escapeId(rel.toTable, true)} AS p
                ON c.fk = p.${escapeId(rel.toColumn, true)}`,
        timeout: 1800
      });
      const sampledCount = Number(rows[0]?.sampledCount ?? 0);
      const orphanCount = Number(rows[0]?.orphanCount ?? 0);
      orphanRelations.push({
        fromTable: rel.fromTable,
        fromColumn: rel.fromColumn,
        toTable: rel.toTable,
        toColumn: rel.toColumn,
        orphanCount,
        sampledCount
      });
      if (orphanCount > 0) {
        findings.push({
          severity: 'warning',
          table: rel.fromTable,
          title: `Orphan references on ${rel.fromTable}.${rel.fromColumn} → ${rel.toTable}`,
          detail: `${orphanCount} of ${sampledCount} sampled rows have no matching ${rel.toTable}.${rel.toColumn}; use LEFT JOIN to avoid dropping records.`
        });
      }
    } catch {
      // Skip timed-out relation check
    }
  }

  const summary: DataSourceQualitySummary = {
    dataSourceId: ds.id,
    database: ds.database,
    scannedAt: new Date().toISOString(),
    cached: false,
    tableCount: visibleModels.length,
    profiledTableCount: tables.length,
    relationCheckCount,
    findings,
    tables,
    orphanRelations
  };

  qualitySummaryCache.set(ds.id, {
    summary,
    expiresAt: Date.now() + QUALITY_CACHE_TTL_MS
  });

  return summary;
}
