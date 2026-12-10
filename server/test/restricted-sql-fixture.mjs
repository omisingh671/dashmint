import { pathToFileURL } from 'node:url';
import mysql from 'mysql2/promise';

export const approvedSqlPassword = 'DashMintDisposableSqlFixture29';
export const workflowSourceId = '00000000-0000-4000-8000-000000000504';
export const enrollmentSourceId = '00000000-0000-4000-8000-000000000505';
export const auditSourceId = '00000000-0000-4000-8000-000000000506';
export const lifecycleSourceId = '00000000-0000-4000-8000-000000000507';
export const enrollmentDatabase = 'dashmint_enrollment_fixture';
export const enrollmentView = 'dashmint_enrollment_v1';

export function approvedSqlFixtures(port) {
  const common = { host: '127.0.0.1', port, sslEnabled: false, password: approvedSqlPassword };
  return {
    [workflowSourceId]: {
      ...common, username: 'workflow_sql_reader', database: 'sample_ecommerce_db',
      views: {
        dm_orders: ['id'],
        dm_items: ['id', 'order_id'],
        dm_payments: ['order_id', 'payment_status', 'paid_amount'],
        dm_events: ['id', 'label']
      }
    },
    [enrollmentSourceId]: {
      ...common, username: 'enrollment_sql_reader', database: enrollmentDatabase,
      views: { [enrollmentView]: ['summary_kind', 'month', 'month_key', 'enrollment_count'] }
    },
    [auditSourceId]: {
      ...common, username: 'audit_sql_reader', database: 'dashmint_audit_customer',
      views: { dm_audit_sales: ['status', 'total_amount'], dm_audit_campaign: ['channel', 'leads', 'clicks'] }
    },
    [lifecycleSourceId]: {
      ...common, username: 'lifecycle_sql_reader', database: 'dashmint_audit_customer',
      views: { dm_audit_lifecycle: ['amount'] }
    }
  };
}

export async function grantApprovedSqlFixture(db, profile) {
  const account = db.escape(profile.username) + "@'127.0.0.1'";
  await db.query(`CREATE USER ${account} IDENTIFIED BY ?`, [profile.password]);
  for (const view of Object.keys(profile.views)) {
    await db.query(`GRANT SELECT ON ${db.escapeId(`${profile.database}.${view}`)} TO ${account}`);
  }
}

export async function bindAuditSqlFixture(port, source, sourceId, createViews) {
  const url = new URL(process.env.DASHMINT_AUDIT_PLATFORM_DB);
  if (url.hostname !== '127.0.0.1' || Number(url.port) !== port || port === 3306 ||
      !['/dashmint_audit_platform', '/dashmint_review_platform'].includes(url.pathname)) {
    throw new Error('Use a disposable audit platform and customer schema on the same private MySQL instance.');
  }
  const db = await mysql.createConnection(url.href);
  try {
    await createViews(db);
    await grantApprovedSqlFixture(db, approvedSqlFixtures(port)[sourceId]);
    await db.execute('UPDATE data_sources SET id = ? WHERE id = ?', [sourceId, source.id]);
    source.id = sourceId;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 3306) throw new Error('Use an isolated MySQL port.');
  process.stdout.write(JSON.stringify(approvedSqlFixtures(port)));
}
