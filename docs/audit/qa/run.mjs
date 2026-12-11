import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import mysql from 'mysql2/promise';
import { auditSourceId, bindAuditSqlFixture } from '../../../server/test/restricted-sql-fixture.mjs';

const api = new URL(process.env.DASHMINT_AUDIT_API ?? 'http://127.0.0.1:15084');
const port = Number(process.env.DASHMINT_AUDIT_MYSQL_PORT ?? 13389);
assert.equal(api.hostname, '127.0.0.1', 'Use only an isolated loopback API');
const database = 'dashmint_audit_customer';
const login = { email: 'super@dashmint.com', password: 'adminpassword' };
const connection = {
  database, host: '127.0.0.1', port, username: 'dashmint_reader', password: 'DashmintFixtureRead28',
  domainHint: 'ecommerce', currencySymbol: 'USD'
};
const read = filename => readFile(new URL(filename, import.meta.url), 'utf8');
const expected = JSON.parse(await read('expected.json'));
const db = await mysql.createConnection({
  host: '127.0.0.1', port, user: connection.username, password: connection.password, database,
  supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, multipleStatements: true
});

let cookie;
async function request(method, path, body, as = cookie) {
  const began = performance.now();
  const response = await fetch(new URL('/api' + path, api), {
    method, signal: AbortSignal.timeout(120000),
    headers: { ...(as ? { cookie: as } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  const data = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
  return { status: response.status, data, bytes: Buffer.byteLength(text), ms: +(performance.now() - began).toFixed(1),
    cookie: response.headers.getSetCookie()[0]?.split(';')[0] };
}
function ok(response, status = 200) {
  assert.equal(response.status, status, JSON.stringify(response.data).slice(0, 500));
  return response.data;
}
function numeric(value) {
  return value == null ? value : String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}
const checks = [];
function compare(id, actual, wanted, detail) {
  checks.push({ id, status: JSON.stringify(actual) === JSON.stringify(wanted) ? 'verified' : 'failed',
    expected: wanted, actual, ...(detail ? { detail } : {}) });
}
const results = { checks, bench: {} };
const aggregate = (table, field, fn = 'SUM', key = 'value') => ({ table, field, function: fn, key });
const dimension = (table, field, key = field, timeGrain) => ({ table, field, key, ...(timeGrain ? { timeGrain } : {}) });
const filter = (table, field, value, operator = 'equals', valueTo) => ({ table, field, value, operator, valueTo });

try {
  const [oracle] = await db.query(await read('oracle.sql'));
  const oracleValues = Object.fromEntries(oracle.filter(Array.isArray).map(([row]) => [row.scenario, numeric(row.expected)]));
  assert.deepEqual(oracleValues, Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, numeric(value)])));
  results.oraclesVerified = Object.keys(oracleValues).length;
  results.database = (await db.query('SELECT VERSION() AS version, @@session.time_zone AS timeZone'))[0][0];
  const signedIn = await request('POST', '/auth/login', login);
  ok(signedIn);
  cookie = signedIn.cookie;
  const createSource = name => request('POST', '/data-sources', { ...connection, name });
  const tested = await request('POST', '/data-sources/test', connection);
  compare('ING-01', ok(tested).tableCount, 12, 'Live MySQL connectivity and base table count');
  compare('ING-02', (await request('POST', '/data-sources/test', { ...connection, password: 'wrong-audit-password' })).status, 400);
  const source = ok(await createSource('Audit business fixtures'), 201);
  await bindAuditSqlFixture(port, source, auditSourceId, async operator => {
    await operator.query('CREATE SQL SECURITY DEFINER VIEW dashmint_audit_customer.dm_audit_sales AS SELECT status, total_amount FROM dashmint_audit_customer.sales_orders');
    await operator.query('CREATE SQL SECURITY DEFINER VIEW dashmint_audit_customer.dm_audit_campaign AS SELECT channel, leads, clicks FROM dashmint_audit_customer.campaign_daily');
  });
  const scan = await request('POST', `/data-sources/${source.id}/introspect`, {});
  const scanned = ok(scan);
  results.bench.schemaScanMs = scan.ms;
  const tableMeta = scanned.models.find(model => model.name === 'sales_orders');
  compare('ING-03', tableMeta.fields.filter(f => ['ordered_at', 'total_amount'].includes(f.name)).map(f => [f.name, f.type, f.isNullable]).sort(),
    [['ordered_at', 'datetime', true], ['total_amount', 'decimal', true]]);

  const imported = ok(await createSource('Audit metadata import sandbox'), 201);
  const upload = text => request('POST', `/data-sources/${imported.id}/upload-schema`, { schemaText: text });
  const mapped = ok(await upload('model SalesOrder {\n id Int @id\n happenedAt DateTime? @map("ordered_at")\n @@map("sales_orders")\n}'));
  compare('ING-04', [mapped.models[0].name, mapped.models[0].fields[1].name], ['sales_orders', 'ordered_at']);
  const invalid = await upload('this is not a Prisma schema');
  const afterInvalid = ok(await request('GET', `/data-sources/${imported.id}`));
  compare('ING-05', { status: invalid.status, tables: afterInvalid.models.length }, { status: 400, tables: 1 });
  const truncated = await upload('model Valid {\n id Int @id\n}\nmodel Incomplete {\n id Int @id');
  const afterTruncated = ok(await request('GET', `/data-sources/${imported.id}`));
  compare('ING-06', [truncated.status, afterTruncated.models.map(model => model.name)], [400, ['sales_orders']]);

  const dashboard = ok(await request('POST', '/dashboards', { name: 'Audit analytics workspace', dataSourceId: source.id }), 201);
  const dashboardId = dashboard.id;
  const legacyUpload = await request('POST', `/dashboards/${dashboardId}/upload-schema`, { schemaText: 'invalid schema' });
  const afterLegacy = ok(await request('GET', `/data-sources/${source.id}`));
  compare('ING-07', [legacyUpload.status, afterLegacy.models.length], [400, 12]);
  const widget = (queryConfig, runtime = {}) => request('POST', '/widgets/preview', { dashboardId, queryConfig, runtime });
  const widgetExport = (queryConfig, runtime = {}) => request('POST', '/widgets/preview/export', { dashboardId, queryConfig, runtime });
  const runMetric = async (queryConfig, runtime) => ok(await widget(queryConfig, runtime)).data[0]?.value;
  const saveReport = (name, definition) => request('POST', '/reports', { dashboardId, name, ...definition });
  const executeSql = (sql, params = {}) => request('POST', '/reports/sql-preview', { dashboardId, sql, ...params });
  const sales = { baseTable: 'sales_orders', metrics: [aggregate('sales_orders', 'total_amount')] };
  const paid = filter('sales_orders', 'status', 'PAID');
  const day = filter('sales_orders', 'ordered_at', '2026-11-01', 'between', '2026-11-01');
  const salesReport = ok(await saveReport('Audit paid sales', {
    baseTable: 'sales_orders', columnsJson: [{ table: 'sales_orders', field: 'total_amount', function: 'SUM' }], filtersJson: [paid]
  }), 201);
  const reportResult = ok(await request('GET', `/reports/${salesReport.id}/query`));
  const reportCsv = ok(await request('GET', `/reports/${salesReport.id}/export`));
  compare('CAL-01', [numeric(await runMetric(sales, { slicers: [paid] })), numeric(reportResult.data[0]['sales_orders.total_amount']), reportCsv.split('\n').at(-1)],
    ['250.04', '250.04', '"250.04"']);
  compare('CAL-02', numeric(await runMetric(sales, { slicers: [day] })), numeric(expected.sales_nov1));
  compare('CAL-03', numeric(await runMetric(sales, { crossFilters: [filter('sales_order_lines', 'sku', 'SKU-A')] })), numeric(expected.sales_sku_a));
  const salesJoin = { type: 'LEFT', fromColumn: 'id', relatedTable: 'sales_order_lines', toColumn: 'order_id' };
  const unsafeJoin = { ...sales, joins: [salesJoin] };
  const unsafeRead = await widget(unsafeJoin);
  const unsafeExport = await widgetExport(unsafeJoin);
  compare('CAL-04', [unsafeRead.status, /can repeat rows/.test(unsafeRead.data.error ?? ''), unsafeExport.status],
    [400, true, 400], 'A fan-out cannot be read or exported as an order-grain total');
  const safeJoin = { ...unsafeJoin, metrics: [aggregate('sales_order_lines', 'quantity')] };
  const [[safeJoinOracle]] = await db.query('SELECT SUM(quantity) AS total FROM sales_order_lines');
  compare('CAL-20', numeric(await runMetric(safeJoin)), numeric(safeJoinOracle.total), 'The same join can sum at line grain');
  const orderCustomerJoin = {
    type: 'LEFT', fromTable: 'sales_orders', fromColumn: 'customer_id', relatedTable: 'customers', toColumn: 'id'
  };
  const multiHop = { ...safeJoin, joins: [salesJoin, orderCustomerJoin] };
  compare('CAL-25', numeric(await runMetric(multiHop)), numeric(safeJoinOracle.total),
    'The line-grain measure survives a hop through orders to unique customers');
  const sqlKpi = { baseTable: 'custom_sql', customSql: 'SELECT SUM(total_amount) AS total FROM dm_audit_sales', valueField: 'total', metrics: [aggregate('custom_sql', 'total', 'NONE')] };
  const sqlFiltered = await widget(sqlKpi, { slicers: [paid] });
  compare('CAL-05', [sqlFiltered.status, /cannot apply the active filters/.test(sqlFiltered.data.error ?? ''),
    (await widgetExport(sqlKpi, { slicers: [paid] })).status, numeric(await runMetric(sqlKpi))],
    [400, true, 400, numeric(expected.sales_all)]);
  const unrelated = { slicers: [filter('campaign_daily', 'channel', 'Search')] };
  const unrelatedResult = await widget(sales, unrelated);
  compare('CAL-06', [unrelatedResult.status, /campaign_daily\.channel/.test(unrelatedResult.data.error ?? ''),
    (await widgetExport(sales, unrelated)).status],
    [400, true, 400], 'A disconnected filter blocks data in both preview and CSV');
  const nullCount = { baseTable: 'sales_orders', metrics: [aggregate('sales_orders', 'total_amount', 'COUNT')] };
  compare('CAL-07', numeric(await runMetric(nullCount)), numeric(expected.sales_known_amounts));
  compare('CAL-08', numeric(await runMetric(sales)), numeric(expected.sales_all), 'Raw source semantics retain duplicate external references');
  const grouped = ok(await widget({ ...sales, dimensions: [dimension('sales_orders', 'status')] }, { includeTotal: true }));
  compare('CAL-09', { rows: grouped.data.length, total: grouped.totalCount }, { rows: 4, total: 4 });
  const countOfAggregate = ok(await widget(sales, { includeTotal: true }));
  compare('CAL-10', { rows: countOfAggregate.data.length, total: countOfAggregate.totalCount }, { rows: 1, total: 1 });
  const noMatch = [filter('sales_orders', 'status', 'NO_MATCH')];
  const emptyAggregate = ok(await widget(sales, { includeTotal: true, slicers: noMatch }));
  const beyondAggregate = ok(await widget(sales, { includeTotal: true, slicers: noMatch, page: 2, limit: 1 }));
  const emptyGroup = ok(await widget({ ...sales, dimensions: [dimension('sales_orders', 'status')] },
    { includeTotal: true, slicers: noMatch }));
  compare('CAL-26', [emptyAggregate.data[0]?.value, emptyAggregate.totalCount, beyondAggregate.data.length,
    beyondAggregate.totalCount, emptyGroup.totalCount], [null, 1, 0, 1, 0]);
  const monthSeries = ok(await widget({ ...sales, dimensions: [dimension('sales_orders', 'ordered_at', 'period', 'month')] }));
  compare('CAL-11', monthSeries.data.filter(row => row.period != null).map(r => [r.period, numeric(r.value)]),
    [['2026-10', '100.01'], ['2026-11', '200.1']]);
  const finance = { baseTable: 'financial_entries', metrics: [aggregate('financial_entries', 'amount')],
    filters: [filter('financial_entries', 'currency_code', 'USD'), filter('financial_entries', 'state', 'POSTED')] };
  compare('CAL-12', numeric(await runMetric(finance)), numeric(expected.finance_posted_usd));
  const financeCsv = ok(await widgetExport(finance));
  compare('CAL-21', financeCsv.trim().split('\n').at(-1), `"${expected.finance_posted_usd}"`);
  const financeTable = ok(await request('GET', '/query/' + dashboardId + '/financial_entries?sortBy=id&sortOrder=DESC&limit=1'));
  compare('CAL-13', numeric(financeTable.data[0].id), numeric(expected.financial_large_id));
  compare('CAL-22', await runMetric(sales, { slicers: [filter('sales_orders', 'status', 'UNMAPPED_STATUS')] }), null);
  const sqlNull = { ...sqlKpi, customSql: "SELECT SUM(total_amount) AS total FROM dm_audit_sales WHERE status = 'UNMAPPED_STATUS'" };
  compare('CAL-23', await runMetric(sqlNull), null, 'A custom SQL KPI also preserves SQL NULL');
  compare('CAL-24', (await widget(sales, { slicers: [filter('sales_orders', 'ordered_at', '2026-02-31', 'between', '2026-02-31')] })).status, 400);
  const [utc] = await db.query("SELECT DATE_FORMAT(occurred_at, '%Y-%m-%dT%H:%i:%s') AS iso FROM financial_entries ORDER BY id DESC LIMIT 1");
  compare('CAL-14', financeTable.data[0].occurred_at, utc[0].iso + '.000Z', 'Fixture session explicitly loaded UTC instants');
  const inventory = { baseTable: 'inventory_snapshots', metrics: [aggregate('inventory_snapshots', 'units_on_hand')] };
  compare('CAL-15', numeric(await runMetric(inventory, { slicers: [filter('inventory_snapshots', 'snapshot_date', '2026-11-01')] })), numeric(expected.inventory_nov1));
  const hr = { baseTable: 'payroll_snapshots', metrics: [aggregate('payroll_snapshots', 'staff_code', 'COUNT_DISTINCT')],
    filters: [filter('payroll_snapshots', 'pay_month', '2026-11-01'), filter('payroll_snapshots', 'employment_state', 'ACTIVE')] };
  compare('CAL-16', numeric(await runMetric(hr)), numeric(expected.hr_active_nov));
  const marketing = ok(await executeSql("SELECT channel, CAST(SUM(leads) / NULLIF(SUM(clicks), 0) AS DECIMAL(12,8)) AS rate FROM dm_audit_campaign GROUP BY channel"));
  compare('CAL-17', [numeric(marketing.data.find(row => row.channel === 'Search').rate), marketing.data.find(row => row.channel === 'Referral').rate],
    [expected.marketing_search_conversion, expected.marketing_zero_denominator]);
  const ops = { baseTable: 'shipment_events', metrics: [aggregate('shipment_events', 'delivery_minutes', 'AVG')] };
  compare('CAL-18', numeric(await runMetric(ops)), numeric(expected.operations_completed_avg));
  const operationsCsv = ok(await request('GET', `/query/${dashboardId}/shipment_events/export?sortBy=id`));
  compare('CAL-19', ['"Receiving, dock 2"', '"Customer said ""later"""', '"Two\nlines"'].map(value => operationsCsv.includes(value)), [true, true, true]);

  const generated = await request('POST', `/dashboards/${dashboardId}/auto-generate`, { replaceExisting: true });
  results.bench.autoGenerateMs = generated.ms;
  const gen = ok(generated, 201);
  compare('LIF-01', gen.pagesCreated > 0 && gen.widgetsCreated > 0, true,
    `${gen.pagesCreated} pages and ${gen.widgetsCreated} widgets created`);
  const page = ok(await request('POST', '/pages', { dashboardId, name: 'Accuracy checks',
    slicers: [{ id: 'order_status', table: 'sales_orders', field: 'status', label: 'Order status', type: 'dropdown' }] }), 201);
  const createWidget = (type, title, queryConfig) => request('POST', `/pages/${page.id}/widgets`, { type, title, queryConfig });
  const editableConfig = { ...sales, dimensions: [dimension('sales_orders', 'status')] };
  const editable = ok(await createWidget('bar', 'Sales by status', editableConfig), 201);
  ok(await createWidget('kpi', 'Sales exact', sales), 201);
  ok(await request('PUT', `/pages/widgets/${editable.id}`, { type: 'donut' }));
  const invalidSave = await createWidget('kpi', 'Invalid saved configuration', { baseTable: 'missing_table', metrics: [aggregate('missing_table', 'missing_field')] });
  assert.ok([201, 400, 422].includes(invalidSave.status));
  const saved = ok(await request('GET', '/pages/dashboard/' + dashboardId)).find(p => p.id === page.id);
  compare('LIF-02', [JSON.parse(saved.slicersJson)[0].field, saved.widgets.find(w => w.id === editable.id).type], ['status', 'donut']);
  const invalidWidget = saved.widgets.find(w => w.title === 'Invalid saved configuration');
  const invalidBatch = invalidWidget ? ok(await request('POST', '/widgets/preview/batch', {
    dashboardId, widgets: [{ id: invalidWidget.id, queryConfig: JSON.parse(invalidWidget.queryConfigJson) }]
  })) : null;
  compare('LIF-03', { accepted: Boolean(invalidWidget), unusable: Boolean(invalidBatch?.results[invalidWidget.id].error) },
    { accepted: false, unusable: false });
  const rejectedEdit = await request('PUT', `/pages/widgets/${editable.id}`, {
    title: 'Invalid replacement', queryConfigJson: '{'
  });
  const recoveredPage = ok(await request('GET', '/pages/dashboard/' + dashboardId)).find(p => p.id === page.id);
  const retained = recoveredPage.widgets.find(w => w.id === editable.id);
  compare('LIF-06', [rejectedEdit.status, retained.title, JSON.parse(retained.queryConfigJson).baseTable],
    [400, 'Sales by status', 'sales_orders']);
  const validEdit = await request('PUT', `/pages/widgets/${editable.id}`, {
    queryConfigJson: JSON.stringify({ ...editableConfig, sortBy: 'status', sortOrder: 'ASC' })
  });
  compare('LIF-07', [validEdit.status, JSON.parse(ok(validEdit).queryConfigJson).sortOrder], [200, 'ASC']);
  const auditPage = ok(await request('GET', '/audit-logs?page=1&limit=5'));
  compare('LIF-04', Array.isArray(auditPage.data ?? auditPage.logs), true);

  const runId = Date.now();
  const adminLogin = { email: `audit-reader-${runId}@example.test`, password: 'DashmintAuditUser29' };
  const adminUser = ok(await request('POST', '/admins', adminLogin), 201);
  ok(await request('POST', '/assignments/reports', { userId: adminUser.id, reportId: salesReport.id, canExport: false }));
  const adminCookie = (await request('POST', '/auth/login', adminLogin)).cookie;
  const ownedReports = ok(await request('GET', '/reports', undefined, adminCookie));
  const ownedDashboards = ok(await request('GET', '/dashboards', undefined, adminCookie));
  compare('LIF-05', [ownedReports.length, ownedDashboards.length, (await request('GET', `/reports/${salesReport.id}/export`, undefined, adminCookie)).status],
    [1, 0, 403]);

  const workload = (size, filtered = false, chartCount = 4) => {
    const table = 'events_' + size;
    const configs = [
      { baseTable: table, metrics: [aggregate(table, 'amount')] },
      { baseTable: table, metrics: [aggregate(table, 'customer_id', 'COUNT_DISTINCT')] },
      { baseTable: table, dimensions: [dimension(table, 'region')], metrics: [aggregate(table, 'amount')] },
      { baseTable: table, dimensions: [dimension(table, 'occurred_at', 'month', 'month')], metrics: [aggregate(table, 'amount')] }
    ];
    return request('POST', '/widgets/preview/batch', {
      dashboardId, widgets: configs.slice(0, chartCount).map((queryConfig, i) => ({ id: String(i), queryConfig })),
      ...(filtered ? { runtime: { slicers: [filter(table, 'status', 'PAID'), filter(table, 'occurred_at', '2025-01-01', 'between', '2025-01-02')] } } : {})
    });
  };
  const timings = [];
  for (const size of [1000, 10000, 100000, 1000000]) {
    const table = `events_${size}`;
    const [aggregateRows] = await db.query(`SELECT COUNT(*) AS n, SUM(amount) AS total, COUNT(DISTINCT customer_id) AS customers FROM ${table}`);
    assert.equal(Number(aggregateRows[0].n), size);
    const [filterRows] = await db.query(`SELECT SUM(amount) AS total FROM ${table} WHERE status='PAID' AND occurred_at >= '2025-01-01' AND occurred_at < '2025-01-03'`);
    const group = [];
    const filtered = [];
    let bytes;
    for (let repeat = 0; repeat < 6; repeat++) {
      const batch = await workload(size);
      const filteredBatch = await workload(size, true);
      const direct = ok(batch).results;
      const narrowed = ok(filteredBatch).results;
      assert.ok(Object.values(direct).every(result => !result.error));
      assert.equal(numeric(direct['0'].data[0].value), numeric(aggregateRows[0].total));
      assert.equal(numeric(direct['1'].data[0].value), numeric(aggregateRows[0].customers));
      assert.equal(numeric(narrowed['0'].data[0].value), numeric(filterRows[0].total));
      group.push(batch.ms);
      filtered.push(filteredBatch.ms);
      bytes = batch.bytes;
    }
    timings.push({ size, group, filtered, bytes });
  }
  results.bench.timings = timings;
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => workload(1000000)));
  for (const batch of concurrent) assert.ok(Object.values(ok(batch).results).every(result => !result.error));
  results.bench.concurrentSix = concurrent.map(batch => batch.ms);
  const plan = await db.query("EXPLAIN SELECT SUM(amount) FROM events_1000000 WHERE status='PAID' AND occurred_at >= '2025-01-01' AND occurred_at < '2025-01-03'");
  results.bench.filteredPlan = plan[0].map(row => ({ type: row.type, key: row.key, rows: row.rows }));
  results.bench.export100k = await request('GET', `/query/${dashboardId}/events_100000/export?sortBy=id`)
    .then(response => ({ ms: response.ms, bytes: response.bytes, status: response.status, rows: response.data.split('\n').length - 1 }));
  compare('PER-01', results.bench.export100k.rows, 100000);
  results.browserFixture = { dashboardId, pageId: page.id, salesReportId: salesReport.id, adminEmail: adminLogin.email };
} finally {
  await db.end();
}
console.log(JSON.stringify(results, null, 2));
if (process.argv.includes('--strict') && checks.some(check => check.status === 'failed')) process.exitCode = 1;
