import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mysql from 'mysql2/promise';

// Run against a disposable local app and bundled ecommerce fixture. The platform
// schema must have been initialized and seeded before running this suite.
const apiUrl = new URL(process.env.DASHMINT_REPORT_TEST_URL);
const platformUrl = new URL(process.env.DASHMINT_REPORT_TEST_DB);
assert.equal(apiUrl.hostname, '127.0.0.1');
assert.equal(platformUrl.hostname, '127.0.0.1');
assert.equal(platformUrl.pathname, '/dashmint_review_platform');

const fixturePassword = 'DashmintFixtureRead28';
const superLogin = { email: 'super@dashmint.com', password: 'adminpassword' };

function client(cookie) {
  return async function request(method, path, { body, status = 200, signal } = {}) {
    const response = await fetch(new URL(path, apiUrl), {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ?? AbortSignal.timeout(30000)
    });
    const value = await response.text();
    assert.equal(response.status, status, `${method} ${path}: ${value.slice(0, 300)}`);
    return {
      data: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(value) : value,
      cookie: response.headers.getSetCookie()[0]?.split(';')[0],
      disposition: response.headers.get('content-disposition')
    };
  };
}

async function signIn(credentials) {
  const { cookie } = await client()('POST', '/api/auth/login', { body: credentials });
  assert.ok(cookie);
  return client(cookie);
}

test('report accuracy, assignment scope, and complete CSVs against MySQL', async t => {
  const db = await mysql.createConnection(platformUrl.href);
  t.after(() => db.end());
  const superAdmin = await signIn(superLogin);
  const suffix = randomUUID().slice(0, 8);
  const events = `qa_events_${suffix}`;
  const count = 50025;
  const table = mysql.escapeId(`sample_ecommerce_db.${events}`);
  const composite = `qa_order_labels_${suffix}`;
  const finance = `qa_financial_entries_${suffix}`;
  const financeTable = mysql.escapeId(`sample_ecommerce_db.${finance}`);
  await db.query(`CREATE TABLE ${financeTable} (id INT PRIMARY KEY, amount DECIMAL(26,4) NOT NULL, currency_code CHAR(3), state VARCHAR(16))`);
  await db.query(`INSERT INTO ${financeTable} VALUES
    (1, 9007199254740992.0100, 'USD', 'POSTED'), (2, 0.0200, 'USD', 'POSTED'),
    (3, -0.0100, 'USD', 'VOID'), (4, 8210.0000, 'INR', 'POSTED')`);
  await db.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, label VARCHAR(50) NOT NULL)`);
  await db.query(
    `CREATE TABLE ${mysql.escapeId(`sample_ecommerce_db.${composite}`)}
     (order_id INT NOT NULL, label_id INT NOT NULL, PRIMARY KEY (order_id, label_id))`
  );
  await db.query('SET SESSION cte_max_recursion_depth = 51000');
  await db.query(
    `INSERT INTO ${table} (id, label)
     WITH RECURSIVE seq AS (SELECT 1 n UNION ALL SELECT n + 1 FROM seq WHERE n < ?)
     SELECT n, CONCAT('Shipment ', n) FROM seq`, [count]
  );

  const { data: source } = await superAdmin('POST', '/api/data-sources', {
    status: 201,
    body: {
      name: `Regression ${suffix}`, host: '127.0.0.1', port: Number(platformUrl.port),
      username: 'dashmint_reader', password: fixturePassword, database: 'sample_ecommerce_db',
      domainHint: 'ecommerce', currencySymbol: 'USD'
    }
  });
  await superAdmin('POST', `/api/data-sources/${source.id}/introspect`, { body: {} });
  const { data: dashboard } = await superAdmin('POST', '/api/dashboards', {
    status: 201, body: { name: `Sales QA ${suffix}`, dataSourceId: source.id }
  });
  const saveReport = (name, definition) => superAdmin('POST', '/api/reports', {
    status: 201, body: { dashboardId: dashboard.id, name, ...definition }
  });
  const credentials = { email: `support-${suffix}@example.test`, password: 'DashmintRegression27' };
  const { data: account } = await superAdmin('POST', '/api/admins', { status: 201, body: credentials });
  const admin = await signIn(credentials);

  const { data: report } = await saveReport('Shipment reconciliation', {
    baseTable: events,
    columnsJson: [{ table: events, field: 'id' }, { table: events, field: 'label' }]
  });
  const shareReport = (reportId, canExport) => superAdmin('POST', '/api/assignments/reports', {
    body: { reportId, userId: account.id, canExport }
  });

  await t.test('money totals require currency scope and match exact SQL across widgets, reports and CSV', async () => {
    const state = { table: finance, field: 'state', operator: 'equals', value: 'POSTED' };
    const metric = { table: finance, field: 'amount', function: 'SUM', key: 'total', format: 'currency' };
    const currency = { table: finance, field: 'currency_code', key: 'currency' };
    const [totals] = await db.query(
      `SELECT currency_code, SUM(amount) AS total FROM ${financeTable} WHERE state = 'POSTED' GROUP BY currency_code`
    );
    const expected = Object.fromEntries(totals.map(row => [row.currency_code, row.total]));
    assert.deepEqual(expected, { INR: '8210.0000', USD: '9007199254740992.0300' });

    const { data: page } = await superAdmin('POST', '/api/pages', {
      status: 201, body: { dashboardId: dashboard.id, name: 'Finance controls' }
    });
    const base = { baseTable: finance, metrics: [metric], filters: [state] };
    const createWidget = (title, type, queryConfig, status = 201) => superAdmin('POST', `/api/pages/${page.id}/widgets`, {
      status, body: { title, type, queryConfig, visualConfig: { format: 'currency' } }
    });
    const mixed = await createWidget('Unsafe total', 'kpi', base, 400);
    assert.match(mixed.data.error, /Choose one currency/i);
    await createWidget('Unsafe share of total', 'donut', { ...base, dimensions: [currency] }, 400);
    const { data: kpi } = await createWidget('Posted USD', 'kpi', { ...base, currencyCode: 'USD' });
    const { data: bar } = await createWidget('Posted totals by currency', 'bar', { ...base, dimensions: [currency] });
    const savedPage = { dashboardId: dashboard.id, pageId: page.id };
    const { data: result } = await superAdmin('POST', '/api/widgets/query', { body: { ...savedPage, widgetId: kpi.id } });
    assert.equal(result.data[0].total, expected.USD);
    assert.equal(result.columns[0].currencyCode, 'USD');
    const { data: grouped } = await superAdmin('POST', '/api/widgets/query', { body: { ...savedPage, widgetId: bar.id } });
    assert.deepEqual(Object.fromEntries(grouped.data.map(row => {
      const [integer, decimals = ''] = String(row.total).split('.');
      return [row.currency, `${integer}.${decimals.padEnd(4, '0')}`];
    })), expected);
    const { data: fixedCsv } = await superAdmin('POST', '/api/widgets/export', { body: { ...savedPage, widgetId: kpi.id } });
    assert.match(fixedCsv, /\(USD\)/);
    assert.ok(fixedCsv.includes(expected.USD));
    const { data: groupedCsv } = await superAdmin('POST', '/api/widgets/export', { body: { ...savedPage, widgetId: bar.id } });
    assert.match(groupedCsv, /"INR","8210(\.0+)?"/);
    assert.ok(groupedCsv.includes(`"USD","${expected.USD}"`));

    const definition = { baseTable: finance, filtersJson: [state], columnsJson: [metric] };
    const invalidReport = await superAdmin('POST', '/api/reports', {
      status: 422, body: { dashboardId: dashboard.id, name: 'Mixed total', ...definition }
    });
    assert.match(invalidReport.data.error, /Choose one currency/i);
    const { data: currencyReport } = await saveReport('Currency reconciliation', {
      ...definition, columnsJson: [currency, metric]
    });
    const { data: reportRows } = await superAdmin('GET', `/api/reports/${currencyReport.id}/query?limit=25`);
    assert.deepEqual(Object.fromEntries(reportRows.data.map(row => [row[`${finance}.currency_code`], row[`${finance}.amount`]])), expected);
    const { data: reportCsv } = await superAdmin('GET', `/api/reports/${currencyReport.id}/export`);
    assert.ok(reportCsv.includes(`"INR","${expected.INR}"`));
    assert.ok(reportCsv.includes(`"USD","${expected.USD}"`));

    await db.query(`INSERT INTO ${financeTable} VALUES (5, 30, NULL, 'POSTED')`);
    try {
      const { data } = await superAdmin('POST', '/api/widgets/query', { status: 400, body: { ...savedPage, widgetId: bar.id } });
      assert.match(data.error, /missing or invalid currency code/i);
      await superAdmin('GET', `/api/reports/${currencyReport.id}/export`, { status: 422 });
    } finally {
      await db.query(`DELETE FROM ${financeTable} WHERE id = 5`);
    }
  });

  await t.test('a view-only recipient can open the report without gaining dashboard access', async () => {
    const { data: assignment } = await shareReport(report.id, false);
    assert.equal(assignment.autoGrantedDashboard, false);
    const { data: home } = await admin('GET', '/api/dashboards');
    assert.deepEqual(home, []);
    const { data: reports } = await admin('GET', '/api/reports');
    assert.deepEqual(reports.map(row => row.id), [report.id]);
    const { data: details } = await admin('GET', `/api/reports/${report.id}`);
    assert.deepEqual(details.assignments, [{ userId: account.id, canExport: false }]);
    assert.equal(details.columnsJson, undefined);
    const { data: result } = await admin('GET', `/api/reports/${report.id}/query?limit=25`);
    assert.equal(result.totalCount, count);
    assert.equal(result.data.length, 25);
    await admin('GET', `/api/pages/dashboard/${dashboard.id}`, { status: 403 });
    await admin('GET', `/api/reports/${report.id}/export`, { status: 403 });
  });

  await t.test('unsafe existing and new totals are blocked while a safe joined measure matches MySQL', async () => {
    const joinsJson = [{ type: 'LEFT', relatedTable: 'order_items', fromColumn: 'id', toColumn: 'order_id' }];
    const columnsJson = [{ table: 'order_items', field: 'quantity', function: 'SUM' }];
    const mixed = [...columnsJson, { table: 'orders', field: 'final_amount', function: 'SUM' }];
    const { data: itemTotals } = await saveReport('Item quantity', { baseTable: 'orders', joinsJson, columnsJson });
    const { data: safe } = await superAdmin('GET', `/api/reports/${itemTotals.id}/query`);
    const [[expected]] = await db.query('SELECT SUM(quantity) AS quantity FROM sample_ecommerce_db.order_items');
    assert.equal(safe.totalCount, 1);
    assert.equal(safe.data[0]['order_items.quantity'], expected.quantity);
    const { data: validation } = await superAdmin('POST', '/api/reports', {
      status: 422,
      body: { dashboardId: dashboard.id, name: 'Unsafe sum', baseTable: 'orders', joinsJson, columnsJson: mixed }
    });
    assert.match(validation.error, /repeat rows used by SUM\(orders\.final_amount\)/);
    await superAdmin('PUT', `/api/reports/${itemTotals.id}`, { status: 422, body: { columnsJson: mixed } });
    const legacyId = randomUUID();
    await db.execute(
      `INSERT INTO reports (id, dashboardId, name, baseTable, columnsJson, joinsJson, filtersJson, updatedAt)
       VALUES (?, ?, 'Legacy mixed-grain totals', 'orders', ?, ?, '[]', NOW())`,
      [legacyId, dashboard.id, JSON.stringify(mixed), JSON.stringify(joinsJson)]
    );
    await superAdmin('GET', `/api/reports/${legacyId}/query`, { status: 422 });
    await superAdmin('GET', `/api/reports/${legacyId}/export`, { status: 422 });
    await superAdmin('POST', '/api/reports', {
      status: 422,
      body: {
        dashboardId: dashboard.id,
        name: 'Composite key only',
        baseTable: 'orders',
        joinsJson: [{ type: 'LEFT', relatedTable: composite, fromColumn: 'id', toColumn: 'order_id' }],
        columnsJson: [mixed[1]]
      }
    });
  });

  await t.test('generated payments state their scope and order items use the extended amount', async () => {
    const { data: generated } = await superAdmin('POST', `/api/dashboards/${dashboard.id}/auto-generate`, {
      status: 201, body: { replaceExisting: true }
    });
    const payments = generated.pages.find(page => page.name === 'Payments');
    const paymentTotal = payments.widgets.find(widget => widget.title === 'Total Recorded Payment Amount');
    assert.match(paymentTotal.subtitle, /all payment statuses/i);
    const items = generated.pages.find(page => page.name === 'Order Items');
    assert.ok(items.widgets.some(widget => widget.title === 'Total Line Amount'));
    assert.ok(items.widgets.every(widget => !widget.title.includes('Unit Price')));
  });

  const { data: page } = await superAdmin('POST', '/api/pages', {
    status: 201,
    body: {
      dashboardId: dashboard.id, name: 'Shipment reconciliation',
      slicers: [{ id: 'shipment', type: 'dropdown', table: events, field: 'label', label: 'Shipment' }]
    }
  });
  const saveWidget = (title, type, queryConfig) => superAdmin('POST', `/api/pages/${page.id}/widgets`, {
    status: 201, body: { title, type, queryConfig }
  });
  const dimensions = [{ key: 'shipment', table: events, field: 'label' }];
  const shipmentQuery = {
    baseTable: events, dimensions, sortBy: `${events}.id`, sortOrder: 'ASC', limit: 20
  };
  const { data: shipmentWidget } = await saveWidget('Shipment table', 'table', shipmentQuery);
  const { data: sqlWidget } = await saveWidget('Shipment SQL table', 'table', {
    baseTable: events, customSql: `SELECT id, label FROM ${mysql.escapeId(events)}`
  });
  const savedPage = { dashboardId: dashboard.id, pageId: page.id };
  const shipmentRequest = { ...savedPage, widgetId: shipmentWidget.id };

  await t.test('saved widget reads, filters, and previews follow the dashboard grant', async () => {
    await admin('POST', '/api/widgets/query', { body: shipmentRequest, status: 403 });
    const { data: grant } = await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: dashboard.id, userId: account.id, permissions: { read: true, export: false } }
    });
    const { data: list } = await admin('GET', `/api/pages/dashboard/${dashboard.id}`);
    const savedSql = list.find(item => item.id === page.id).widgets.find(item => item.id === sqlWidget.id);
    assert.equal(JSON.parse(savedSql.queryConfigJson).customSql, undefined);
    const { data: details } = await admin('GET', `/api/dashboards/${dashboard.id}`);
    assert.equal(details.canManageDashboard, false);

    const { data: options } = await admin('POST', '/api/widgets/slicer-options', {
      body: { ...savedPage, slicerId: 'shipment', search: 'Shipment 50025' }
    });
    assert.deepEqual(options.values, ['Shipment 50025']);
    const { data: filtered } = await admin('POST', '/api/widgets/query', {
      body: {
        ...shipmentRequest,
        runtime: { slicers: [{ table: events, field: 'label', operator: 'in', value: ['Shipment 50025'] }] }
      }
    });
    assert.deepEqual(filtered.data, [{ shipment: 'Shipment 50025' }]);
    await admin('POST', '/api/widgets/export', { body: shipmentRequest, status: 403 });

    const preview = { dashboardId: dashboard.id, queryConfig: shipmentQuery, runtime: { limit: 1 } };
    await admin('POST', '/api/widgets/preview', { body: preview, status: 403 });
    const { data: previewResult } = await superAdmin('POST', '/api/widgets/preview', { body: preview });
    assert.deepEqual(previewResult.data, [{ shipment: 'Shipment 1' }]);

    const kpiPreview = {
      dashboardId: dashboard.id,
      presentation: { widgetType: 'kpi' },
      queryConfig: {
        baseTable: events,
        limit: 1,
        metrics: [{ key: 'total', table: events, field: 'id', function: 'COUNT_DISTINCT' }],
        filters: [{ table: events, field: 'id', operator: 'greaterThan', value: 50020 }]
      },
      runtime: { slicers: [{ table: events, field: 'label', operator: 'in', value: ['Shipment 50025'] }] }
    };
    await admin('POST', '/api/widgets/preview/sql', { body: kpiPreview, status: 403 });
    const { data: generated } = await superAdmin('POST', '/api/widgets/preview/sql', { body: kpiPreview });
    assert.match(generated.sql, /^SELECT COUNT\(DISTINCT .+\) AS `total`/);
    assert.match(generated.sql, /\nLIMIT \? OFFSET \?$/);
    assert.deepEqual(generated.parameters, [50020, 'Shipment 50025', 1, 0]);
    assert.deepEqual(generated.unappliedFilters, []);
    const customerUrl = new URL(platformUrl);
    customerUrl.pathname = '/sample_ecommerce_db';
    const customer = await mysql.createConnection(customerUrl.href);
    try {
      const [rows] = await customer.query(generated.sql, generated.parameters);
      assert.deepEqual(rows, [{ total: 1 }]);
      const { data: kpiResult } = await superAdmin('POST', '/api/widgets/preview', { body: kpiPreview });
      assert.deepEqual(kpiResult.data, rows);
    } finally {
      await customer.end();
    }

    const { data: chart } = await saveWidget('Shipments by label', 'bar', {
      baseTable: events, dimensions,
      metrics: [{ key: 'count', table: events, field: 'id', function: 'COUNT' }], limit: 2
    });
    const { data: timeline } = await saveWidget('Orders by month', 'line', {
      baseTable: 'orders',
      dimensions: [{ key: 'period', table: 'orders', field: 'ordered_at', timeGrain: 'month' }],
      metrics: [{ key: 'count', table: 'orders', field: 'id', function: 'COUNT' }]
    });
    const { data: batch } = await admin('POST', '/api/widgets/query-batch', {
      body: {
        ...savedPage, widgets: [{ id: chart.id }, { id: shipmentWidget.id }],
        runtime: { crossFilters: [{ table: events, field: 'label', operator: 'equals', value: 'Shipment 50025', sourceWidgetId: chart.id }] }
      }
    });
    assert.equal(batch.results[chart.id].data.length, 2);
    assert.deepEqual(batch.results[shipmentWidget.id].data, [{ shipment: 'Shipment 50025' }]);
    const { data: daily } = await admin('POST', '/api/widgets/query-batch', {
      body: { ...savedPage, widgets: [{ id: timeline.id, runtime: { timeGrain: 'day' } }] }
    });
    assert.equal(daily.results[timeline.id].columns[0].timeGrain, 'day');
    assert.match(daily.results[timeline.id].data[0].period, /^\d{4}-\d{2}-\d{2}$/);

    await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: dashboard.id, userId: account.id, permissions: { read: false, export: true } }
    });
    assert.deepEqual((await admin('GET', '/api/dashboards')).data, []);
    await admin('GET', `/api/dashboards/${dashboard.id}`, { status: 403 });
    await admin('POST', '/api/widgets/export', { body: shipmentRequest, status: 403 });
    await superAdmin('DELETE', `/api/assignments/${grant.id}`);
    await admin('POST', '/api/widgets/query', { body: shipmentRequest, status: 403 });
  });

  await t.test('structured, SQL, table, and widget CSVs contain all matching rows', async () => {
    await shareReport(report.id, true);
    const standalone = await admin('GET', `/api/reports/${report.id}/export?search=Shipment+50025`);
    assert.match(standalone.data, /"Shipment 50025"$/);
    assert.deepEqual((await admin('GET', '/api/dashboards')).data, []);
    const { data: custom } = await saveReport('Shipment SQL', {
      customSql: `SELECT id, label FROM ${mysql.escapeId(events)}`
    });
    await shareReport(custom.id, true);
    await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: dashboard.id, userId: account.id, permissions: { read: true, export: true } }
    });

    const exports = await Promise.all([
      admin('GET', `/api/reports/${report.id}/export?sortBy=${events}.id`),
      admin('GET', `/api/reports/${custom.id}/export?sortBy=id`),
      admin('GET', `/api/query/${dashboard.id}/${events}/export?sortBy=id`),
      admin('POST', '/api/widgets/export', { body: shipmentRequest }),
      admin('POST', '/api/widgets/export', {
        body: { ...savedPage, widgetId: sqlWidget.id, runtime: { sortBy: 'id' } }
      })
    ]);
    for (const csv of exports) {
      const rows = csv.data.split('\n');
      assert.match(csv.disposition, /attachment;.*\.csv/);
      assert.equal(rows.length, count + 1);
      assert.match(rows.at(-1), /"Shipment 50025"$/);
    }
    const rowIds = exports[0].data.split('\n').slice(1).map(line => Number(line.match(/^"(\d+)","/)?.[1]));
    assert.ok(rowIds.every((id, index) => id === index + 1));

    const empty = await admin('GET', `/api/reports/${report.id}/export?search=unknown-shipment-label`);
    assert.equal(empty.data.split('\n').length, 1);
    const filtered = await admin('GET', `/api/reports/${report.id}/export?search=Shipment+50025`);
    assert.equal(filtered.data.split('\n').length, 2);
    assert.match(filtered.data, /"Shipment 50025"$/);
    await shareReport(report.id, false);
    await admin('GET', `/api/reports/${report.id}/export`, { status: 403 });
  });

  await t.test('credential updates preserve saved reports when the proposed reader has narrower access', async () => {
    const narrowerAccount = mysql.escape(`review_${suffix}`) + "@'127.0.0.1'";
    await db.query(`CREATE USER ${narrowerAccount} IDENTIFIED BY ?`, [fixturePassword]);
    try {
      await db.query(`GRANT SELECT ON sample_ecommerce_db.categories TO ${narrowerAccount}`);
      const original = await superAdmin('GET', `/api/data-sources/${source.id}`);
      const update = await superAdmin('PUT', `/api/data-sources/${source.id}`, {
        status: 409, body: { username: `review_${suffix}`, password: fixturePassword }
      });
      assert.ok(update.data.affected.some(asset => asset.id === report.id));
      const after = await superAdmin('GET', `/api/data-sources/${source.id}`);
      assert.equal(after.data.username, original.data.username);
      assert.deepEqual(after.data.models.map(model => model.name), original.data.models.map(model => model.name));
      const reportQuery = await superAdmin('GET', `/api/reports/${report.id}/query?limit=1&sortBy=${events}.id`);
      assert.equal(reportQuery.data.data[0][`${events}.label`], 'Shipment 1');
      await superAdmin('PUT', `/api/data-sources/${source.id}`, { body: { password: fixturePassword } });
      const compatible = await superAdmin('GET', `/api/reports/${report.id}/query?limit=1&sortBy=${events}.id`);
      assert.deepEqual(compatible.data.data, reportQuery.data.data);
    } finally {
      await db.query(`DROP USER ${narrowerAccount}`);
    }
  });

  // Leave a report-only recipient in the disposable instance for the browser walkthrough.
  const { data: assignments } = await superAdmin('GET', '/api/assignments');
  const dashboardGrant = assignments.find(row => row.userId === account.id && row.dashboardId === dashboard.id);
  await superAdmin('DELETE', `/api/assignments/${dashboardGrant.id}`);
  t.diagnostic(`Browser fixture user: ${credentials.email}`);
});
