import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const totalSql = `SELECT enrollment_count AS total_orders
FROM dashmint_enrollment_v1 WHERE summary_kind = 'total'`;
export const monthlySql = `SELECT month, month_key, enrollment_count AS orders
FROM dashmint_enrollment_v1 WHERE summary_kind = 'monthly' ORDER BY month_key`;

const dashboardName = 'IFACET Production (Read Replica) Dashboard';
const pageName = 'Learning & Enrollment Overview';
const monthlyDigest = '12aa1726cfc7b959141f4e1914cb8eaaffabc4e6f9857a2e1276e6b6af91f2b4';
const definitions = [
  { kind: 'report', title: 'Total Unique Enrollments', digest: '0faa32d77c8b72463b730ccf87baab2cc901ebb44537f2b43fde96681ef769d8', replacement: totalSql },
  { kind: 'report', title: 'Monthly Enrollment Trend', digest: monthlyDigest, replacement: monthlySql },
  { kind: 'widget', title: 'Monthly Enrollment Trend', digest: monthlyDigest, replacement: monthlySql },
  { kind: 'widget', title: 'Monthly Enrollment Trend - FY 2026-27', digest: monthlyDigest, replacement: monthlySql }
];

async function queryResult(connection, statement) {
  const [rows, fields] = await connection.query({ sql: statement, timeout: 15000 });
  const columns = fields.map(field => field.name);
  return JSON.stringify({ columns, rows: rows.map(row => columns.map(column => row[column] == null ? null : String(row[column]))) });
}

async function run() {
  const { default: prisma } = await import('../../../server/dist/lib/prisma.js');
  const { withRestrictedSql } = await import('../../../server/dist/services/restrictedSql.js');
  const { dbPoolManager } = await import('../../../server/dist/services/query.js');
  let sourceId;
  try {
    const dashboards = await prisma.dashboard.findMany({
      where: { name: dashboardName },
      select: {
        dataSourceId: true,
        reports: { select: { id: true, name: true, customSql: true } },
        pages: { where: { name: pageName }, select: { widgets: { select: { id: true, title: true, queryConfigJson: true } } } }
      }
    });
    if (dashboards.length !== 1 || !dashboards[0].dataSourceId) throw new Error('Expected one matching dashboard with a source.');
    const dashboard = dashboards[0];
    sourceId = dashboard.dataSourceId;
    const assets = definitions.map(definition => {
      const matches = definition.kind === 'report'
        ? dashboard.reports.filter(report => report.name === definition.title)
        : dashboard.pages.flatMap(page => page.widgets).filter(widget => widget.title === definition.title);
      if (matches.length !== 1) throw new Error(`Expected a unique ${definition.kind} named ${definition.title}.`);
      const asset = matches[0];
      const original = definition.kind === 'report' ? asset.customSql : JSON.parse(asset.queryConfigJson).customSql;
      if (typeof original !== 'string' || createHash('sha256').update(original).digest('hex') !== definition.digest) {
        throw new Error(`${definition.kind} ${definition.title} changed since the audit. Review the revised SQL before reconciling.`);
      }
      return { ...definition, original };
    });

    // Check the approved connection before querying the source with the legacy identity.
    const restricted = await withRestrictedSql(sourceId, async connection => {
      await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      try {
        return new Map([[totalSql, await queryResult(connection, totalSql)], [monthlySql, await queryResult(connection, monthlySql)]]);
      } finally {
        await connection.rollback();
      }
    });
    const connection = await (await dbPoolManager.getPool(sourceId)).getConnection();
    try {
      await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      const results = new Map();
      for (const { kind, title, original, replacement } of assets) {
        if (!results.has(original)) {
          const legacy = await queryResult(connection, original);
          const candidate = await queryResult(connection, replacement);
          results.set(original, legacy === candidate && candidate === restricted.get(replacement));
        }
        const matches = results.get(original);
        console.log(`${kind} ${title}: ${matches ? 'reconciled' : 'differs'}`);
        if (!matches) process.exitCode = 1;
      }
    } finally {
      await connection.rollback().finally(() => connection.release());
    }
  } catch (error) {
    const message = error?.code === 'SQL_SOURCE_REVIEW_REQUIRED' || !error?.code ? error.message : error.code;
    console.error(`Reconciliation stopped: ${message}`);
    process.exitCode = 1;
  } finally {
    await Promise.allSettled([prisma.$disconnect(), ...(sourceId ? [dbPoolManager.closePool(sourceId)] : [])]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // mysql2 keeps the restricted pool open for the application process.
  await run();
  process.exit(process.exitCode ?? 0);
}
