import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import { bindAuditSqlFixture, lifecycleSourceId } from '../../../server/test/restricted-sql-fixture.mjs';

const origin = new URL(process.env.DASHMINT_AUDIT_API ?? 'http://127.0.0.1:15084');
assert.equal(origin.hostname, '127.0.0.1');
const port = Number(process.env.DASHMINT_AUDIT_MYSQL_PORT ?? 13389);
const checks = [];
function verify(id, actual, expected) {
  checks.push({ id, status: JSON.stringify(actual) === JSON.stringify(expected) ? 'verified' : 'failed', expected, actual });
}
let superCookie;
async function call(method, path, body, cookie = superCookie) {
  const response = await fetch(new URL('/api' + path, origin), {
    method, signal: AbortSignal.timeout(30000),
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = response.headers.get('content-type')?.includes('application/json')
    ? await response.json()
    : await response.text();
  return { status: response.status, data, cookie: response.headers.getSetCookie()[0]?.split(';')[0] };
}
function ok(response, status = 200) {
  assert.equal(response.status, status, JSON.stringify(response.data).slice(0, 500));
  return response.data;
}
const login = await call('POST', '/auth/login', { email: 'super@dashmint.com', password: 'adminpassword' });
ok(login);
superCookie = login.cookie;
const db = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', database: 'dashmint_audit_customer' });
const suffix = randomUUID().slice(0, 8);
const table = 'audit_revision_' + suffix;
const escaped = mysql.escapeId(table);
let tableCreated = false;
try {
  await db.query(`CREATE TABLE ${escaped} (id INT PRIMARY KEY, status VARCHAR(20), amount DECIMAL(10,2) NOT NULL)`);
  tableCreated = true;
  await db.query(`INSERT INTO ${escaped} VALUES (1, 'READY', 12.34), (2, 'WAITING', 7.66)`);
  const newSource = async (database, bindSql = false) => {
    const source = ok(await call('POST', '/data-sources', {
      name: `Lifecycle ${database} ${suffix}`, database, host: '127.0.0.1', port,
      username: 'dashmint_reader', password: 'DashmintFixtureRead28', currencySymbol: 'USD'
    }), 201);
    if (bindSql) await bindAuditSqlFixture(port, source, lifecycleSourceId, operator => operator.query(
      `CREATE SQL SECURITY DEFINER VIEW dashmint_audit_customer.dm_audit_lifecycle AS SELECT amount FROM dashmint_audit_customer.${escaped}`
    ));
    ok(await call('POST', `/data-sources/${source.id}/introspect`, {}));
    return source;
  };
  const source = await newSource('dashmint_audit_customer', true);
  const dashboard = ok(await call('POST', '/dashboards', {
    name: 'Lifecycle assurance ' + suffix, dataSourceId: source.id
  }), 201);
  const path = '/dashboards/' + dashboard.id;
  const report = ok(await call('POST', '/reports', {
    dashboardId: dashboard.id, name: 'Source revision total', baseTable: table,
    columnsJson: [{ table, field: 'amount', function: 'SUM' }]
  }), 201);
  const query = () => call('GET', `/reports/${report.id}/query`);
  verify('EXT-01', ok(await query()).data[0][table + '.amount'], '20.00');
  await db.query(`UPDATE ${escaped} SET amount=17.34 WHERE id=1`);
  verify('EXT-02', ok(await query()).data[0][table + '.amount'], '25.00');

  const metadata = ok(await call('GET', '/data-sources/' + source.id)).models.find(model => model.name === table);
  const statusField = metadata.fields.find(field => field.name === 'status');
  ok(await call('PUT', `/data-sources/${source.id}/schema-config`, {
    config: { models: [{ id: metadata.id, fields: [{ id: statusField.id, isVisible: false }] }] }
  }));
  const read = ok(await call('GET', `/query/${dashboard.id}/${table}?sortBy=id`));
  verify('EXT-03', [read.columns.some(column => column.name === 'status'), read.data.length], [false, 2]);

  const dependentPage = ok(await call('POST', '/pages', {
    dashboardId: dashboard.id, name: 'Dependent page',
    slicers: [{ id: 'amount', table, field: 'amount', type: 'dropdown', label: 'Amount' }]
  }), 201);
  const dependentWidget = ok(await call('POST', '/pages/' + dependentPage.id + '/widgets', {
    title: 'Dependent total', type: 'kpi',
    queryConfig: { baseTable: table, metrics: [{ key: 'total', table, field: 'amount', function: 'SUM' }] }
  }), 201);
  await db.query(`ALTER TABLE ${escaped} RENAME COLUMN amount TO replacement_amount`);
  try {
    const scan = await call('POST', `/data-sources/${source.id}/introspect`, {});
    const reportAfter = await query();
    const reportExport = await call('GET', `/reports/${report.id}/export`);
    const afterScan = ok(await call('GET', '/data-sources/' + source.id)).models.find(model => model.name === table);
    const affected = scan.data.affected || [];
    verify('EXT-04', [
      scan.status, reportAfter.status, reportAfter.data.code, reportExport.status,
      afterScan.fields.some(field => field.name === 'amount'),
      [dependentPage.id, dependentWidget.id, report.id].every(id =>
        affected.some(item => item.id === id && item.missing?.includes(table + '.amount'))
      )
    ], [409, 409, 'REPORT_SOURCE_UNAVAILABLE', 409, true, true]);
  } finally {
    await db.query(`ALTER TABLE ${escaped} RENAME COLUMN replacement_amount TO amount`);
    ok(await call('POST', `/data-sources/${source.id}/introspect`, {}));
  }
  verify('EXT-05', ok(await query()).data[0][table + '.amount'], '25.00');
  const replacement = await newSource('sample_ecommerce_db');
  const switched = await call('PUT', path, { dataSourceId: replacement.id });
  verify('EXT-06', [switched.status, ok(await query()).data[0][table + '.amount'],
    ok(await call('GET', path)).dataSourceId === source.id],
    [409, '25.00', true]);
  const compatible = await newSource('dashmint_audit_customer');
  const moved = await call('PUT', path, { dataSourceId: compatible.id });
  verify('EXT-13', [moved.status, moved.data.dataSourceId === compatible.id, ok(await query()).data[0][table + '.amount']],
    [200, true, '25.00']);
  ok(await call('PUT', path, { dataSourceId: source.id, name: 'Lifecycle verified ' + suffix }));

  const sqlDashboard = ok(await call('POST', '/dashboards', { name: 'SQL lifecycle ' + suffix, dataSourceId: source.id }), 201);
  const sqlPath = '/dashboards/' + sqlDashboard.id;
  const sqlReport = ok(await call('POST', '/reports', {
    dashboardId: sqlDashboard.id, name: 'Source SQL',
    customSql: 'SELECT SUM(amount) AS total FROM dm_audit_lifecycle'
  }), 201);
  const sqlSwitch = await call('PUT', sqlPath, { dataSourceId: replacement.id });
  const currentSql = ok(await call('GET', `/reports/${sqlReport.id}/query`));
  verify('EXT-14', [sqlSwitch.status, sqlSwitch.data.affected?.[0]?.kind, currentSql.data[0].total], [409, 'report', '25.00']);
  ok(await call('DELETE', sqlPath));

  const relationPath = '/relations/' + dashboard.id;
  const edge = { fromTable: table, fromColumn: 'id', toTable: 'customers', toColumn: 'id' };
  const relation = ok(await call('POST', relationPath, edge), 201);
  const duplicate = await call('POST', relationPath, edge);
  const isListed = ok(await call('GET', relationPath)).some(row => row.id === relation.id);
  ok(await call('DELETE', relationPath + '/' + relation.id));
  const remains = ok(await call('GET', relationPath)).some(row => row.id === relation.id);
  verify('EXT-07', [isListed, duplicate.status, remains], [true, 400, false]);
  const suggestions = ok(await call('GET', '/reports/suggestions?dashboardId=' + dashboard.id));
  verify('EXT-08', Array.isArray(suggestions) && suggestions.length > 0, true);

  const page = ok(await call('POST', '/pages', { dashboardId: dashboard.id, name: 'Draft page' }), 201);
  const queryConfig = { baseTable: table, metrics: [{ key: 'total', table, field: 'amount', function: 'SUM' }] };
  const a = ok(await call('POST', '/pages/' + page.id + '/widgets', { title: 'First', type: 'kpi', queryConfig }), 201);
  const b = ok(await call('POST', '/pages/' + page.id + '/widgets', { title: 'Second', type: 'kpi', queryConfig }), 201);
  ok(await call('PUT', '/pages/' + page.id, { name: 'Reordered page' }));
  ok(await call('PUT', '/pages/' + page.id + '/reorder-widgets', {
    layouts: [{ id: a.id, layout: { colSpan: 6, order: 1 } }, { id: b.id, layout: { colSpan: 3, order: 0 } }]
  }));
  const saved = ok(await call('GET', '/pages/dashboard/' + dashboard.id)).find(row => row.id === page.id);
  verify('EXT-09', [saved.name, saved.widgets.find(widget => widget.id === a.id).layoutJson && JSON.parse(saved.widgets.find(widget => widget.id === a.id).layoutJson).order], ['Reordered page', 1]);
  ok(await call('DELETE', '/pages/widgets/' + b.id));
  ok(await call('DELETE', '/pages/' + page.id));
  verify('EXT-10', ok(await call('GET', '/pages/dashboard/' + dashboard.id)).some(row => row.id === page.id), false);

  const credentials = { email: `audit-lifecycle-${suffix}@example.test`, password: 'DashmintAuditUser29' };
  const admin = ok(await call('POST', '/admins', credentials), 201);
  const grant = ok(await call('POST', '/assignments/reports', { userId: admin.id, reportId: report.id, canExport: false }));
  const adminLogin = await call('POST', '/auth/login', credentials);
  ok(adminLogin);
  const readAsAdmin = () => call('GET', `/reports/${report.id}/query`, undefined, adminLogin.cookie);
  const beforeRevoke = await readAsAdmin();
  ok(await call('DELETE', '/assignments/reports/' + grant.id));
  verify('EXT-11', [beforeRevoke.status, (await readAsAdmin()).status], [200, 403]);
  ok(await call('DELETE', '/admins/' + admin.id));
  ok(await call('DELETE', '/reports/' + report.id));
  ok(await call('DELETE', path));
  ok(await call('DELETE', '/data-sources/' + replacement.id));
  ok(await call('DELETE', '/data-sources/' + compatible.id));
  ok(await call('DELETE', '/data-sources/' + source.id));
  verify('EXT-12', (await call('GET', path)).status, 404);
} finally {
  try {
    if (tableCreated) await db.query('DROP VIEW IF EXISTS dm_audit_lifecycle');
    if (tableCreated) await db.query(`DROP TABLE ${escaped}`);
  } finally {
    await db.end();
  }
}
console.log(JSON.stringify({ checks }, null, 2));
if (process.argv.includes('--strict') && checks.some(check => check.status === 'failed')) process.exitCode = 1;
