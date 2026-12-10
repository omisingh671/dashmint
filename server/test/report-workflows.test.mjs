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
      disposition: response.headers.get('content-disposition'),
      joinWarnings: response.headers.get('x-dashmint-join-warnings')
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

  await t.test('qualified multi-hop report joins reconcile with MySQL and CSV while legacy paths stay explicit', async () => {
    const fromLine = { type: 'INNER', relatedTable: 'orders', fromColumn: 'order_id', toColumn: 'id' };
    const fromOrder = { type: 'INNER', relatedTable: 'payments', fromColumn: 'id', toColumn: 'order_id' };
    const shape = {
      baseTable: 'order_items',
      columnsJson: [
        { table: 'order_items', field: 'id', alias: 'Line' },
        { table: 'orders', field: 'id', alias: 'Order' }
      ],
      filtersJson: [
        { table: 'order_items', field: 'id', operator: 'greaterThan', value: '2' },
        { table: 'order_items', field: 'id', operator: 'lessThan', value: '5' }
      ],
      defaultSortColumn: 'order_items.id'
    };
    const values = rows => rows.map(row => Object.values(row));
    const csvRows = csv => csv.trimEnd().split('\n').slice(1);
    const assertReport = async (id, expected, params = '', warnings = []) => {
      const { data: result } = await superAdmin('GET', `/api/reports/${id}/query${params}`);
      const csv = await superAdmin('GET', `/api/reports/${id}/export${params}`);
      assert.equal(result.totalCount, expected.length);
      assert.deepEqual(result.data.map(row => result.columns.map(column => row[column.name])), expected);
      assert.deepEqual(csvRows(csv.data), expected.map(row => row.map(value => `"${value}"`).join(',')));
      assert.deepEqual(result.joinWarnings ?? [], warnings);
      assert.equal(csv.joinWarnings, warnings.length ? String(warnings.length) : null);
    };

    const [baseOracle] = await db.query(
      `SELECT i.id, o.id AS order_id, p.id AS product_id
       FROM sample_ecommerce_db.order_items i
       JOIN sample_ecommerce_db.orders o ON o.id = i.order_id
       JOIN sample_ecommerce_db.products p ON p.id = i.product_id
       WHERE i.id IN (3, 4) ORDER BY i.id`
    );
    assert.deepEqual(values(baseOracle), [[3, 3, 2], [4, 3, 3]]);
    const { data: legacyBase } = await saveReport('BI-02 base-table joins', {
      ...shape,
      joinsJson: [fromLine, { type: 'INNER', relatedTable: 'products', fromColumn: 'product_id', toColumn: 'id' }],
      columnsJson: [...shape.columnsJson, { table: 'products', field: 'id', alias: 'Product' }]
    });
    await assertReport(legacyBase.id, values(baseOracle));

    // Both sample lines belong to order 3. The other join connects line 4 to order 4's payment.
    const multiHopSql = `SELECT i.id AS line_id, o.id AS order_id, p.paid_amount
      FROM order_items i
      JOIN orders o ON o.id = i.order_id
      JOIN payments p ON p.order_id = o.id
      WHERE i.id IN (3, 4)`;
    const [intended] = await db.query(
      `SELECT i.id AS line_id, i.order_id, p.paid_amount
       FROM sample_ecommerce_db.order_items i
       JOIN sample_ecommerce_db.payments p ON p.order_id = i.order_id
       WHERE i.id IN (3, 4) ORDER BY i.id`
    );
    assert.deepEqual(values(intended), [[3, 3, '223.00'], [4, 3, '223.00']]);
    const { data: sqlReport } = await saveReport('BI-02 authored multi-hop SQL', { customSql: multiHopSql });
    await assertReport(sqlReport.id, values(intended), '?sortBy=line_id&sortOrder=ASC');

    const paymentShape = { ...shape, columnsJson: [...shape.columnsJson, { table: 'payments', field: 'paid_amount', alias: 'Paid' }] };
    const { data: ambiguous } = await saveReport('BI-02 unqualified payment source', {
      ...paymentShape, joinsJson: [fromLine, fromOrder]
    });
    const { data: qualified } = await saveReport('BI-02 qualified payment source', {
      ...paymentShape, joinsJson: [fromLine, { ...fromOrder, fromTable: 'orders' }]
    });
    assert.equal(JSON.parse(qualified.joinsJson)[1].fromTable, 'orders');
    await assertReport(ambiguous.id, [[3, 3, '223.00'], [4, 3, '423.00']], '', [
      "Join 2 to 'payments' uses the legacy source 'order_items.id'. The column also exists on orders. Ask a report author to confirm the source column."
    ]);
    await assertReport(qualified.id, values(intended));
    const { data: secondPage } = await superAdmin('GET', `/api/reports/${qualified.id}/query?limit=1&page=2`);
    assert.equal(secondPage.totalCount, 2);
    assert.equal(secondPage.data[0]['payments.paid_amount'], '223.00');

    const laterTableOnly = randomUUID();
    const customerJoin = { type: 'INNER', fromColumn: 'customer_id', relatedTable: 'customers', toColumn: 'id' };
    await db.execute(
      `INSERT INTO reports (id, dashboardId, name, baseTable, columnsJson, joinsJson, filtersJson, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [laterTableOnly, dashboard.id, 'BI-02 later-table-only key', shape.baseTable, JSON.stringify(shape.columnsJson),
        JSON.stringify([fromLine, customerJoin]),
        JSON.stringify(shape.filtersJson)]
    );
    const brokenQuery = await superAdmin('GET', `/api/reports/${laterTableOnly}/query`, { status: 409 });
    const brokenCsv = await superAdmin('GET', `/api/reports/${laterTableOnly}/export`, { status: 409 });
    assert.equal(brokenQuery.data.code, 'REPORT_JOIN_REVIEW_REQUIRED');
    assert.match(brokenQuery.data.error, /Select the source and target columns explicitly/);
    assert.deepEqual(brokenCsv.data, brokenQuery.data);

    const invalidOrder = await superAdmin('PUT', `/api/reports/${qualified.id}`, {
      status: 422,
      body: { joinsJson: [{ ...fromOrder, fromTable: 'orders' }, fromLine] }
    });
    assert.equal(invalidOrder.data.code, 'REPORT_JOIN_REVIEW_REQUIRED');
    assert.match(invalidOrder.data.error, /base table or an earlier join/);
    await assertReport(qualified.id, values(intended));

    const verifiedJoins = [fromLine, { ...customerJoin, fromTable: 'orders' }];
    await superAdmin('PUT', `/api/reports/${laterTableOnly}`, {
      body: {
        joinsJson: verifiedJoins,
        columnsJson: [
          { table: 'customers', field: 'id', alias: 'Customer' },
          { table: 'order_items', field: 'id', alias: 'Lines', function: 'COUNT' }
        ]
      }
    });
    const [customerOracle] = await db.query(
      `SELECT o.customer_id, COUNT(*) AS line_count
       FROM sample_ecommerce_db.order_items i
       JOIN sample_ecommerce_db.orders o ON o.id = i.order_id
       WHERE i.id IN (3, 4) GROUP BY o.customer_id`
    );
    assert.deepEqual(values(customerOracle), [[3, 2]]);
    await assertReport(laterTableOnly, values(customerOracle));

    await superAdmin('PUT', `/api/reports/${ambiguous.id}`, {
      body: { joinsJson: [fromLine, { ...fromOrder, fromTable: 'order_items' }] }
    });
    await assertReport(ambiguous.id, [[3, 3, '223.00'], [4, 3, '423.00']]);
  });

  await t.test('saved report filters preserve supported operators and reject invalid filters until repaired', async () => {
    const definition = {
      baseTable: 'orders',
      columnsJson: [
        { table: 'orders', field: 'id', alias: 'Order' },
        { table: 'orders', field: 'final_amount', alias: 'Amount' }
      ],
      defaultSortColumn: 'orders.id'
    };
    const shipped = { table: 'orders', field: 'status', operator: 'equals', value: 'SHIPPED' };
    const cases = [
      { filter: shipped, where: 'status = ?', parameter: 'SHIPPED', ids: [11, 15] },
      { filter: { table: 'orders', field: 'order_number', operator: 'contains', value: '1009' }, where: 'order_number LIKE ?', parameter: '%1009%', ids: [9] },
      { filter: { table: 'orders', field: 'id', operator: 'greaterThan', value: 16 }, where: 'id > ?', parameter: 16, ids: [17, 18] },
      { filter: { table: 'orders', field: 'id', operator: 'lessThan', value: '3' }, where: 'id < ?', parameter: '3', ids: [1, 2] }
    ];

    const assertQueryAndCsv = async (reportId, expected, request = superAdmin) => {
      const { data: reportRows } = await request('GET', `/api/reports/${reportId}/query`);
      const { data: reportCsv } = await request('GET', `/api/reports/${reportId}/export`);
      assert.equal(reportRows.totalCount, expected.length);
      assert.deepEqual(
        reportRows.data.map(row => [row['orders.id'], row['orders.final_amount']]),
        expected.map(row => [row.id, row.final_amount])
      );
      assert.equal(reportCsv.trimEnd(), [
        '"Order","Amount"',
        ...expected.map(row => `"${row.id}","${row.final_amount}"`)
      ].join('\n'));
    };

    for (const { filter, where, parameter, ids } of cases) {
      const [expected] = await db.execute(
        `SELECT id, final_amount FROM sample_ecommerce_db.orders WHERE ${where} ORDER BY id`,
        [parameter]
      );
      assert.deepEqual(expected.map(row => row.id), ids);
      const { data: saved } = await saveReport(`BI-03 supported ${filter.operator}`, {
        ...definition, filtersJson: JSON.stringify([filter])
      });
      await assertQueryAndCsv(saved.id, expected);
    }

    const selectedOrders = { table: 'orders', field: 'id', operator: 'in', value: ['11'] };
    const invalidFilters = [shipped, selectedOrders];
    const reviewCode = 'REPORT_FILTER_REVIEW_REQUIRED';
    const unsupportedMessage = /Filter 2 uses an unsupported operator/;
    for (const { filtersJson, error } of [
      { filtersJson: invalidFilters, error: unsupportedMessage },
      { filtersJson: [{ ...shipped, value: ['SHIPPED'] }], error: /Filter 1 needs a text, numeric or boolean value/ },
      { filtersJson: '[', error: /invalid JSON/ },
      { filtersJson: null, error: /must be a list/ }
    ]) {
      const invalidSave = await superAdmin('POST', '/api/reports', {
        status: 422,
        body: { dashboardId: dashboard.id, name: 'BI-03 invalid filter', ...definition, filtersJson }
      });
      assert.equal(invalidSave.data.code, reviewCode);
      assert.match(invalidSave.data.error, error);
    }

    const [intended] = await db.execute(
      'SELECT id, final_amount FROM sample_ecommerce_db.orders WHERE status = ? AND id IN (?) ORDER BY id',
      ['SHIPPED', 11]
    );
    assert.deepEqual(intended.map(row => [row.id, row.final_amount]), [[11, '307.00']]);
    const repairedFilters = [shipped, { ...selectedOrders, operator: 'equals', value: '11' }];
    const { data: valid } = await saveReport('BI-03 valid order selection', {
      ...definition, filtersJson: repairedFilters
    });
    const invalidUpdate = await superAdmin('PUT', `/api/reports/${valid.id}`, {
      status: 422, body: { filtersJson: invalidFilters }
    });
    assert.equal(invalidUpdate.data.code, reviewCode);
    assert.match(invalidUpdate.data.error, unsupportedMessage);
    const { data: unchanged } = await superAdmin('GET', `/api/reports/${valid.id}`);
    assert.deepEqual(JSON.parse(unchanged.filtersJson), repairedFilters);
    await assertQueryAndCsv(valid.id, intended);

    // This row represents a report persisted before validation was introduced.
    const legacyId = randomUUID();
    await db.execute(
      `INSERT INTO reports (id, dashboardId, name, baseTable, columnsJson, joinsJson, filtersJson, defaultSortColumn, updatedAt)
       VALUES (?, ?, ?, ?, ?, '[]', ?, ?, NOW())`,
      [legacyId, dashboard.id, 'BI-03 legacy order selection', definition.baseTable,
        JSON.stringify(definition.columnsJson), JSON.stringify(invalidFilters), definition.defaultSortColumn]
    );
    const { data: legacy } = await superAdmin('GET', `/api/reports/${legacyId}`);
    assert.deepEqual(JSON.parse(legacy.filtersJson), invalidFilters);
    await shareReport(legacyId, true);
    for (const endpoint of ['query', 'export']) {
      const blockedAuthor = await superAdmin('GET', `/api/reports/${legacyId}/${endpoint}`, { status: 409 });
      assert.equal(blockedAuthor.data.code, reviewCode);
      assert.match(blockedAuthor.data.error, unsupportedMessage);
      assert.equal(blockedAuthor.disposition, null);
      const blockedReader = await admin('GET', `/api/reports/${legacyId}/${endpoint}`, { status: 409 });
      assert.deepEqual(blockedReader.data, {
        code: reviewCode, error: 'A filter in this report needs review. Ask a super admin to check the report definition.'
      });
      assert.equal(blockedReader.disposition, null);
    }
    await superAdmin('PUT', `/api/reports/${legacyId}`, { body: { filtersJson: repairedFilters } });
    await assertQueryAndCsv(legacyId, intended, admin);

    // For authored SQL, filtering remains in the statement.
    const { data: authored } = await saveReport('BI-03 authored SQL filters', {
      customSql: 'SELECT id FROM orders WHERE id = 11', filtersJson: invalidFilters
    });
    const { data: authoredRows } = await superAdmin('GET', `/api/reports/${authored.id}/query`);
    const { data: authoredCsv } = await superAdmin('GET', `/api/reports/${authored.id}/export`);
    assert.deepEqual(authoredRows.data, [{ id: 11 }]);
    assert.equal(authoredCsv.trimEnd().split('\n').at(-1), '"11"');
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

  await t.test('related order filters honor both matching modes in preview, dashboard, and CSV', async () => {
    const { data: linePage } = await superAdmin('POST', '/api/pages', {
      status: 201,
      body: {
        dashboardId: dashboard.id,
        name: 'Order line filter reconciliation',
        slicers: [
          { id: 'product', type: 'dropdown', table: 'order_items', field: 'product_id', label: 'Product' },
          { id: 'quantity', type: 'dropdown', table: 'order_items', field: 'quantity', label: 'Quantity' },
          { id: 'line-total', type: 'dropdown', table: 'order_items', field: 'line_total', label: 'Line total' }
        ]
      }
    });
    const saveLineWidget = (title, type, queryConfig) => superAdmin('POST', `/api/pages/${linePage.id}/widgets`, {
      status: 201, body: { title, type, queryConfig }
    });
    const orderQuery = {
      baseTable: 'orders',
      metrics: [{ key: 'total', table: 'orders', field: 'final_amount', function: 'SUM' }]
    };
    const relatedFields = {
      relation: { fromTable: 'order_items', fromColumn: 'order_id', toTable: 'orders', toColumn: 'id' },
      fields: ['product_id', 'quantity']
    };
    const sameLineQuery = { ...orderQuery, sameLineFilterGroups: [relatedFields] };
    const { data: orderKpi } = await saveLineWidget('Order totals, separate lines', 'kpi', orderQuery);
    const { data: sameLineKpi } = await saveLineWidget('Order totals, same line', 'kpi', sameLineQuery);
    const { data: lineDetail } = await saveLineWidget('Matching lines', 'table', {
      baseTable: 'order_items',
      dimensions: [{ key: 'orderId', table: 'order_items', field: 'order_id' }],
      sortBy: 'orderId'
    });
    const { data: productChart } = await saveLineWidget('Lines by product', 'bar', {
      baseTable: 'order_items',
      dimensions: [{ key: 'product', table: 'order_items', field: 'product_id' }],
      metrics: [{ key: 'count', table: 'order_items', field: 'id', function: 'COUNT' }]
    });
    const scope = { dashboardId: dashboard.id, pageId: linePage.id };
    const { data: savedPages } = await superAdmin('GET', `/api/pages/dashboard/${dashboard.id}`);
    const savedWidgets = savedPages.find(candidate => candidate.id === linePage.id).widgets;
    const savedQuery = id => JSON.parse(savedWidgets.find(widget => widget.id === id).queryConfigJson);
    assert.equal(savedQuery(orderKpi.id).sameLineFilterGroups, undefined);
    assert.deepEqual(savedQuery(sameLineKpi.id).sameLineFilterGroups, [relatedFields]);

    const invalidGroup = { ...relatedFields, relation: { ...relatedFields.relation, fromColumn: 'id' } };
    const invalidSave = await superAdmin('POST', `/api/pages/${linePage.id}/widgets`, {
      status: 400,
      body: { title: 'Invalid child relationship', type: 'kpi', queryConfig: { ...orderQuery, sameLineFilterGroups: [invalidGroup] } }
    });
    assert.match(invalidSave.data.error, /needs a saved relationship/);
    const overlappingGroups = await superAdmin('POST', '/api/widgets/preview', {
      status: 400,
      body: { dashboardId: dashboard.id, queryConfig: { ...orderQuery, sameLineFilterGroups: [relatedFields, relatedFields] } }
    });
    assert.match(overlappingGroups.data.error, /assign each field to one same-line group/);

    const option = (field, value) => ({ table: 'order_items', field, operator: 'in', value: [String(value)] });
    const scenarios = [
      { product: 4, quantity: 1, sameLineIds: [13], separateLineIds: [9, 13], sameLineTotal: 393, separateLineTotal: 667 },
      { product: 3, quantity: 2, sameLineIds: [], separateLineIds: [9], sameLineTotal: null, separateLineTotal: 274 }
    ];

    for (const scenario of scenarios) {
      const { product, quantity } = scenario;
      const [sameLine] = await db.execute(
        `SELECT o.id, o.final_amount FROM sample_ecommerce_db.orders o
         WHERE o.id IN (
           SELECT order_id FROM sample_ecommerce_db.order_items WHERE product_id = ? AND quantity = ?
         ) ORDER BY o.id`,
        [product, quantity]
      );
      const [separateLine] = await db.execute(
        `SELECT o.id, o.final_amount FROM sample_ecommerce_db.orders o
         WHERE o.id IN (
           SELECT order_id FROM sample_ecommerce_db.order_items GROUP BY order_id
           HAVING MAX(product_id = ?) = 1 AND MAX(quantity = ?) = 1
         ) ORDER BY o.id`,
        [product, quantity]
      );
      const total = rows => rows.length ? rows.reduce((sum, row) => sum + Number(row.final_amount), 0) : null;
      assert.deepEqual(sameLine.map(row => row.id), scenario.sameLineIds);
      assert.deepEqual(separateLine.map(row => row.id), scenario.separateLineIds);
      assert.equal(total(sameLine), scenario.sameLineTotal);
      assert.equal(total(separateLine), scenario.separateLineTotal);

      const runtimeContexts = [
        { slicers: [option('product_id', product), option('quantity', quantity)] },
        {
          slicers: [option('quantity', quantity)],
          crossFilters: [{
            table: 'order_items', field: 'product_id', operator: 'equals',
            value: String(product), sourceWidgetId: productChart.id
          }]
        }
      ];

      for (const runtime of runtimeContexts) {
        const { data: batch } = await superAdmin('POST', '/api/widgets/query-batch', {
          body: { ...scope, widgets: [{ id: orderKpi.id }, { id: sameLineKpi.id }, { id: lineDetail.id }], runtime }
        });
        assert.deepEqual(batch.results[lineDetail.id].data, sameLine.map(row => ({ orderId: row.id })));
        const modes = [
          { widgetId: orderKpi.id, queryConfig: orderQuery, expected: scenario.separateLineTotal },
          { widgetId: sameLineKpi.id, queryConfig: sameLineQuery, expected: scenario.sameLineTotal }
        ];
        for (const { widgetId, queryConfig, expected } of modes) {
          const previewRequest = { dashboardId: dashboard.id, queryConfig, runtime };
          const { data: preview } = await superAdmin('POST', '/api/widgets/preview', { body: previewRequest });
          assert.deepEqual(preview.data, [{ total: expected }]);
          assert.deepEqual(batch.results[widgetId].data, preview.data);

          const { data: csv } = await superAdmin('POST', '/api/widgets/export', {
            body: { ...scope, widgetId, runtime }
          });
          const { data: previewCsv } = await superAdmin('POST', '/api/widgets/preview/export', { body: previewRequest });
          assert.equal(csv.trimEnd().split('\n').at(-1), `"${expected ?? ''}"`);
          assert.equal(previewCsv, csv);
        }
      }
    }

    const ungroupedFilter = await superAdmin('POST', '/api/widgets/query', {
      body: {
        ...scope, widgetId: sameLineKpi.id,
        runtime: { slicers: [option('product_id', 4), option('quantity', 1), option('line_total', 199)] }
      }
    });
    assert.deepEqual(ungroupedFilter.data.data, [{ total: 393 }]);

    for (const slicers of [[], [option('product_id', 4)]]) {
      const { data: batch } = await superAdmin('POST', '/api/widgets/query-batch', {
        body: { ...scope, widgets: [{ id: orderKpi.id }, { id: sameLineKpi.id }], runtime: { slicers } }
      });
      assert.equal(batch.results[sameLineKpi.id].error, undefined);
      assert.deepEqual(batch.results[sameLineKpi.id].data, batch.results[orderKpi.id].data);
    }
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
