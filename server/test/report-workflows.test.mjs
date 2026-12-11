import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import mysql from 'mysql2/promise';
import { approvedSqlFixtures, enrollmentDatabase, enrollmentSourceId, enrollmentView, grantApprovedSqlFixture, workflowSourceId } from './restricted-sql-fixture.mjs';
import { monthlySql, totalSql } from '../../docs/audit/sql/ifacet-enrollment.mjs';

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
      asOf: response.headers.get('x-dashmint-as-of'),
      snapshotFrom: response.headers.get('x-dashmint-from-date'),
      snapshotPolicy: response.headers.get('x-dashmint-snapshot-policy'),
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
  const inventory = `qa_inventory_${suffix}`;
  const inventoryTable = mysql.escapeId(`sample_ecommerce_db.${inventory}`);
  const sqlFixtures = approvedSqlFixtures(Number(platformUrl.port));
  await db.query(`CREATE TABLE ${financeTable} (id INT PRIMARY KEY, amount DECIMAL(26,4) NOT NULL, currency_code CHAR(3), state VARCHAR(16))`);
  await db.query(`INSERT INTO ${financeTable} VALUES
    (1, 9007199254740992.0100, 'USD', 'POSTED'), (2, 0.0200, 'USD', 'POSTED'),
    (3, -0.0100, 'USD', 'VOID'), (4, 8210.0000, 'INR', 'POSTED')`);
  await db.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, label VARCHAR(50) NOT NULL)`);
  await db.query(`CREATE TABLE ${inventoryTable} (
    id INT PRIMARY KEY, sku VARCHAR(12) NOT NULL, warehouse VARCHAR(12) NOT NULL,
    recorded_at DATETIME(6) NOT NULL, quantity DECIMAL(12,2), state VARCHAR(12) NOT NULL
  )`);
  await db.query(`INSERT INTO ${inventoryTable} VALUES
    (1,'A','east','2025-03-01 09:00:00',100,'open'), (2,'A','west','2025-03-01 09:00:00',40,'open'),
    (3,'A','east','2025-03-02 23:59:59.999999',95,'open'), (4,'A','east','2025-03-02 23:59:59.999999',90,'closed'),
    (5,'A','east','2025-03-03 00:00:00',NULL,'closed')`);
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
  await db.query('CREATE SQL SECURITY DEFINER VIEW sample_ecommerce_db.dm_orders AS SELECT id FROM sample_ecommerce_db.orders');
  await db.query('CREATE SQL SECURITY DEFINER VIEW sample_ecommerce_db.dm_items AS SELECT id, order_id FROM sample_ecommerce_db.order_items');
  await db.query('CREATE SQL SECURITY DEFINER VIEW sample_ecommerce_db.dm_payments AS SELECT order_id, payment_status, paid_amount FROM sample_ecommerce_db.payments');
  await db.query(`CREATE SQL SECURITY DEFINER VIEW sample_ecommerce_db.dm_events AS SELECT id, label FROM ${table}`);
  await grantApprovedSqlFixture(db, sqlFixtures[workflowSourceId]);

  const { data: source } = await superAdmin('POST', '/api/data-sources', {
    status: 201,
    body: {
      name: `Regression ${suffix}`, host: '127.0.0.1', port: Number(platformUrl.port),
      username: 'dashmint_reader', password: fixturePassword, database: 'sample_ecommerce_db',
      domainHint: 'ecommerce', currencySymbol: 'USD'
    }
  });
  await db.execute('UPDATE data_sources SET id = ? WHERE id = ?', [workflowSourceId, source.id]);
  source.id = workflowSourceId;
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
      FROM dm_items i
      JOIN dm_orders o ON o.id = i.order_id
      JOIN dm_payments p ON p.order_id = o.id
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
      customSql: 'SELECT id FROM dm_orders WHERE id = 11', filtersJson: invalidFilters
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
    baseTable: events, customSql: 'SELECT id, label FROM dm_events'
  });
  const savedPage = { dashboardId: dashboard.id, pageId: page.id };
  const shipmentRequest = { ...savedPage, widgetId: shipmentWidget.id };

  await t.test('IFACET Unique Learners uses reviewed generation preview, preserves existing widgets and reconciles with CSV', async t => {
    const database = 'dashmint_ifacet_reviewed_fixture';
    await db.query(`CREATE DATABASE ${mysql.escapeId(database)}`);
    const fixtureUrl = new URL(platformUrl);
    fixtureUrl.pathname = `/${database}`;
    const fixture = await mysql.createConnection({ uri: fixtureUrl.href, multipleStatements: true });
    t.after(() => fixture.end());
    await fixture.query(await readFile(new URL('../../docs/audit/qa/ifacet-reviewed-enrollments.sql', import.meta.url), 'utf8'));
    await db.query(`GRANT SELECT, SHOW VIEW ON ${mysql.escapeId(database)}.* TO 'dashmint_reader'@'127.0.0.1'`);
    const { data: localSource } = await superAdmin('POST', '/api/data-sources', { status: 201, body: {
      name: 'IFACET local enrollment fixture', host: '127.0.0.1', port: Number(platformUrl.port), database,
      username: 'dashmint_reader', password: fixturePassword, domainHint: 'education'
    } });
    await superAdmin('POST', `/api/data-sources/${localSource.id}/introspect`, { body: {} });
    const { data: localDashboard } = await superAdmin('POST', '/api/dashboards', { status: 201, body: {
      name: 'IFACET Local Enrollment Pilot', dataSourceId: localSource.id
    } });
    const dashboardId = localDashboard.id;
    const generator = `/api/dashboards/${dashboardId}/auto-generate`;
    const listPages = async () => (await superAdmin('GET', `/api/pages/dashboard/${dashboardId}`)).data;
    await superAdmin('POST', generator, { status: 201, body: {} });
    const before = await listPages();
    assert.ok(before[0].widgets.length > 0, 'Existing starter widgets must be present');

    const [[original]] = await fixture.query(`SELECT COUNT(*) AS total FROM (
      SELECT learner_key FROM enrollment_events WHERE eligibility = 'eligible' AND learner_key IS NOT NULL GROUP BY learner_key
    ) AS learners`);
    assert.equal(original.total, 2);
    const { data: measure } = await superAdmin('POST', `/api/analytics-model/${dashboardId}/measures`, {
      status: 201,
      body: {
        name: 'Unique Learners', expected: String(original.total), evidence: 'The independent fixture rollup contains L1 and L2.',
        definition: {
          table: 'enrollment_events', field: 'learner_key', function: 'COUNT_DISTINCT', dateField: 'enrolled_at',
          description: 'Distinct learners with at least one eligible enrollment in the selected period.',
          filters: [{ field: 'eligibility', value: 'eligible' }]
        }
      }
    });
    const inputs = { reviewedMeasureRevisionId: measure.id };
    await admin('POST', generator, { status: 403, body: { ...inputs, previewOnly: true } });
    await superAdmin('POST', generator, { status: 400, body: inputs });
    const { data: proposal } = await superAdmin('POST', generator, { body: { ...inputs, previewOnly: true } });
    assert.equal(proposal.reviewedMeasure.value, original.total);
    assert.equal(proposal.reviewedMeasure.revision, measure.revision);
    assert.equal(proposal.pages[0].candidates[0].title, 'Unique Learners · v1');
    assert.equal(proposal.pages[0].slicers[0].field, 'enrolled_at');
    assert.deepEqual(await listPages(), before);

    const apply = { ...inputs, proposalId: proposal.proposalId };
    await fixture.execute("INSERT INTO enrollment_events VALUES (7, 'L4', 'A', '2026-04-05', 'eligible')");
    const stale = await superAdmin('POST', generator, { status: 400, body: apply });
    assert.match(stale.data.error, /proposal or count may have changed/);
    await fixture.execute('DELETE FROM enrollment_events WHERE id = 7');
    await superAdmin('POST', generator, { status: 400, body: { ...apply, replaceExisting: true } });
    const { data: added } = await superAdmin('POST', generator, { status: 201, body: apply });
    const addedPage = added.pages[0];
    const widget = addedPage.widgets[0];
    assert.equal(added.widgetsCreated, 1);
    assert.equal(JSON.parse(widget.queryConfigJson).measureRevisionId, measure.id);
    const after = await listPages();
    assert.deepEqual(after.filter(page => page.id !== addedPage.id), before);
    const repeated = await superAdmin('POST', generator, { status: 400, body: apply });
    assert.match(repeated.data.error, /already has a KPI/);
    assert.deepEqual(await listPages(), after);

    const saved = { dashboardId, pageId: addedPage.id, widgetId: widget.id };
    const allTime = await superAdmin('POST', '/api/widgets/query', { body: saved });
    assert.deepEqual(allTime.data.data, [{ metric_val: original.total }]);
    const endOfApril = { table: 'enrollment_events', field: 'enrolled_at', operator: 'between', value: '2026-04-01', valueTo: '2026-04-30' };
    const runtime = { slicers: [endOfApril] };
    const { data: batch } = await superAdmin('POST', '/api/widgets/query-batch', {
      body: { dashboardId, pageId: addedPage.id, widgets: [{ id: widget.id }], runtime }
    });
    assert.deepEqual(batch.results[widget.id].data, [{ metric_val: 1 }]);
    const csv = await superAdmin('POST', '/api/widgets/export', { body: saved });
    const filteredCsv = await superAdmin('POST', '/api/widgets/export', { body: { ...saved, runtime } });
    assert.equal(csv.data, '"Unique Learners · v1"\n"2"');
    assert.equal(filteredCsv.data, '"Unique Learners · v1"\n"1"');
  });

  await t.test('reviewed measure revisions reconcile across widgets, reports and exports', async () => {
    const [[{ total }]] = await db.query("SELECT COUNT(DISTINCT id) AS total FROM sample_ecommerce_db.orders WHERE status='SHIPPED'");
    const payload = { name: 'Shipped orders', definition: {
      table: 'orders', field: 'id', function: 'COUNT_DISTINCT', description: 'One count per shipped order ID.', filters: [{ field: 'status', value: 'SHIPPED' }]
    }, expected: String(total), evidence: 'Independent count of unique shipped order IDs in the fixture.' };
    const modelRoute = `/api/analytics-model/${dashboard.id}`;
    await superAdmin('POST', `${modelRoute}/measures`, { body: { ...payload, expected: '999999' }, status: 422 });
    const { data: revision } = await superAdmin('POST', `${modelRoute}/measures`, { body: payload, status: 201 });
    const { data: next } = await superAdmin('POST', `${modelRoute}/measures`, { body: payload, status: 201 });
    assert.equal(next.revision, revision.revision + 1);
    const queryConfig = { baseTable: 'orders', measureRevisionId: revision.id };
    const { data: widget } = await saveWidget('Reviewed orders', 'kpi', queryConfig);
    const stored = { ...savedPage, widgetId: widget.id };
    assert.deepEqual((await superAdmin('POST', '/api/widgets/query', { body: stored })).data.data, [{ metric_val: total }]);
    const { data: linked } = await saveReport('Linked shipped orders', {
      baseTable: 'orders', columnsJson: [{ table: 'orders', field: 'id', measureRevisionId: revision.id }]
    });
    assert.deepEqual((await superAdmin('GET', `/api/reports/${linked.id}/query`)).data.data, [{ 'orders.id': total }]);
    const reportCsv = await superAdmin('GET', `/api/reports/${linked.id}/export`);
    const widgetCsv = await superAdmin('POST', '/api/widgets/export', { body: stored });
    assert.equal(reportCsv.data, `"Shipped orders · v1"\n"${total}"`);
    assert.equal(widgetCsv.data, reportCsv.data);
    const compound = { table: composite, field: 'order_id', function: 'COUNT', description: 'One row per order and label.', filters: [] };
    const grainEvidence = { name: 'Order-label facts', expected: '0', evidence: 'The empty order-label fixture has a two-column primary key.' };
    await superAdmin('POST', `${modelRoute}/measures`, { status: 422, body: {
      ...grainEvidence, definition: { ...compound, grainKeys: ['order_id'] }
    } });
    await superAdmin('POST', `${modelRoute}/measures`, { status: 201, body: {
      ...grainEvidence, definition: { ...compound, grainKeys: ['order_id', 'label_id'] }
    } });
    const [[{ paymentCount }]] = await db.query("SELECT COUNT(*) AS paymentCount FROM sample_ecommerce_db.payments");
    const { data: reviewedPayments } = await superAdmin('POST', `${modelRoute}/measures`, { status: 201, body: {
      name: 'Payment records by customer location', expected: String(paymentCount), evidence: 'Independent payment fact count.',
      definition: {
        table: 'payments', field: 'id', function: 'COUNT', dateField: 'paid_at', dateRole: 'Paid date', grainKeys: ['id'],
        description: 'One row per payment, associated with its order customer.', filters: [],
        filterPaths: [{ table: 'customers', field: 'country', direction: 'forward', relations: [
          { fromTable: 'payments', fromColumn: 'order_id', toTable: 'orders', toColumn: 'id' },
          { fromTable: 'orders', fromColumn: 'customer_id', toTable: 'customers', toColumn: 'id' }
        ] }]
      }
    } });
    const [[sampleCountry]] = await db.query("SELECT country FROM sample_ecommerce_db.customers ORDER BY id LIMIT 1");
    const [[{ scopedPaymentCount }]] = await db.execute(`SELECT COUNT(*) AS scopedPaymentCount FROM sample_ecommerce_db.payments p
      JOIN sample_ecommerce_db.orders o ON p.order_id = o.id JOIN sample_ecommerce_db.customers c ON o.customer_id = c.id WHERE c.country = ?`,
    [sampleCountry.country]);
    const paymentScope = await superAdmin('POST', '/api/widgets/preview', { body: {
      dashboardId: dashboard.id, queryConfig: { baseTable: 'payments', measureRevisionId: reviewedPayments.id },
      runtime: { slicers: [{ table: 'customers', field: 'country', operator: 'equals', value: sampleCountry.country }] }
    } });
    assert.deepEqual(paymentScope.data.data, [{ metric_val: scopedPaymentCount }]);
    assert.deepEqual(paymentScope.data.filterContext.businessDate, { field: 'payments.paid_at', role: 'Paid date' });
    assert.deepEqual(paymentScope.data.filterContext.entries[0].path, ['payments.order_id → orders.id', 'orders.customer_id → customers.id']);
    const [[oracle]] = await db.query(`SELECT
      CAST(SUM(id) / NULLIF(SUM(customer_id), 0) AS CHAR) AS ratio,
      DATE_FORMAT(MIN(ordered_at), '%Y-%m-%d') AS snapshotDate
      FROM sample_ecommerce_db.orders`);
    const [[snapshot]] = await db.execute(`SELECT CAST(SUM(final_amount) AS CHAR) AS amount FROM sample_ecommerce_db.orders
      WHERE ordered_at >= ? AND ordered_at < DATE_ADD(?, INTERVAL 1 DAY)`, [oracle.snapshotDate, oracle.snapshotDate]);
    for (const [name, overrides, expected] of [
      ['Fixture ratio', { function: 'SUM_RATIO', denominator: 'customer_id' }, oracle.ratio],
      ['Fixture snapshot', { function: 'SUM', field: 'final_amount', dateField: 'ordered_at', snapshotDate: oracle.snapshotDate }, snapshot.amount]
    ]) {
      const definition = { ...payload.definition, ...overrides, description: name, filters: [] };
      const { data: reviewed } = await superAdmin('POST', `${modelRoute}/measures`, { body: { ...payload, name, definition, expected }, status: 201 });
      const config = { baseTable: 'orders', measureRevisionId: reviewed.id };
      const { data: projected } = await saveWidget(name, 'kpi', config);
      const { data: linkedReport } = await saveReport(name, { baseTable: 'orders',
        columnsJson: [{ table: 'orders', field: definition.field, measureRevisionId: reviewed.id }] });
      const fromWidget = await superAdmin('POST', '/api/widgets/query', { body: { ...savedPage, widgetId: projected.id } });
      const fromReport = await superAdmin('GET', `/api/reports/${linkedReport.id}/query`);
      const canonical = value => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      assert.equal(canonical(fromWidget.data.data[0].metric_val), canonical(expected));
      assert.equal(canonical(fromReport.data.data[0][`orders.${definition.field}`]), canonical(expected));
    }
    const { data: profile } = await superAdmin('GET', `${modelRoute}/profile?table=orders`);
    const [[{ orderCount }]] = await db.query('SELECT COUNT(*) AS orderCount FROM sample_ecommerce_db.orders');
    assert.equal(profile.sampled, orderCount);
    assert.equal(profile.columns.find(column => column.field === 'id').nulls, 0);
    await admin('GET', `${modelRoute}/profile?table=orders`, { status: 403 });
  });

  await t.test('rolling inventory selects one latest quantity per entity across preview, dashboard, reports and CSV', async () => {
    const day = '2025-03-02';
    const dateField = 'recorded_at';
    const { data: inventoryPage } = await superAdmin('POST', '/api/pages', { status: 201, body: {
      dashboardId: dashboard.id, name: 'Inventory as of',
      slicers: [{ id: 'inventory-date', type: 'dateRange', table: inventory, field: dateField, label: 'Inventory date' }]
    } });
    const runtimeFor = date => ({ slicers: [{ table: inventory, field: dateField, operator: 'between', value: date, valueTo: date }] });
    const scope = { dashboardId: dashboard.id, pageId: inventoryPage.id };
    for (const [policy, expected] of [['carryForward', '130.00'], ['sameDay', '90.00']]) {
      const { data: revision } = await superAdmin('POST', `/api/analytics-model/${dashboard.id}/measures`, { status: 201, body: {
        name: `Stock ${policy}`, expected, evidence: 'Fixture ledger at business close, breaking timestamp ties by ID.',
        definition: { table: inventory, field: 'quantity', function: 'SUM', description: 'Latest stock per SKU and warehouse.',
          dateField, filters: [], rollingSnapshot: { asOfDate: day, policy, entityKeys: ['sku', 'warehouse'], tieBreaker: 'id' } }
      } });
      assert.deepEqual(revision.evidence.snapshot, { asOfDate: day, policy });
      const queryConfig = { baseTable: inventory, measureRevisionId: revision.id };
      const { data: widget } = await superAdmin('POST', `/api/pages/${inventoryPage.id}/widgets`, { status: 201, body: {
        queryConfig, title: `Stock ${policy}`, type: 'kpi'
      } });
      const runtime = runtimeFor(day);
      runtime.slicers[0].value = '2025-02-20';
      const draft = { dashboardId: dashboard.id, queryConfig, runtime, presentation: { widgetType: 'kpi' } };
      const saved = { ...scope, widgetId: widget.id, runtime };
      const preview = await superAdmin('POST', '/api/widgets/preview', { body: draft });
      const batch = await superAdmin('POST', '/api/widgets/query-batch', { body: { ...scope, widgets: [{ id: widget.id }], runtime } });
      for (const result of [preview.data, batch.data.results[widget.id]]) {
        assert.deepEqual(result.snapshot, { asOfDate: day, policy });
        assert.equal(result.data[0].metric_val, expected);
        assert.deepEqual(result.filterContext.entries, [
          { source: 'page', stage: 'asOf', field: `${inventory}.${dateField}`, value: day }
        ]);
      }
      const { data: linked } = await saveReport(`Stock ${policy}`, {
        baseTable: inventory, columnsJson: [{ table: inventory, field: 'quantity', measureRevisionId: revision.id }]
      });
      const fromReport = await superAdmin('GET', `/api/reports/${linked.id}/query?asOf=${day}`);
      assert.equal(fromReport.data.data[0][`${inventory}.quantity`], expected);
      for (const csv of [
        await superAdmin('POST', '/api/widgets/export', { body: saved }),
        await superAdmin('GET', `/api/reports/${linked.id}/export?asOf=${day}`)
      ]) {
        assert.equal(csv.asOf, day);
        assert.equal(csv.snapshotPolicy, policy);
        assert.equal(csv.data.split('\n').at(-1), `"${expected}"`);
      }
      const previousDay = await superAdmin('GET', `/api/reports/${linked.id}/query?asOf=2025-03-01`);
      assert.equal(previousDay.data.data[0][`${inventory}.quantity`], '140.00');
      const unknown = await superAdmin('POST', '/api/widgets/query', { body: { ...saved, runtime: runtimeFor('2025-03-03') } });
      assert.equal(unknown.data.data[0].metric_val, null);
      const dailyConfig = { ...queryConfig, dimensions: [{ table: inventory, field: dateField, key: 'day', timeGrain: 'day' }] };
      const dailyRange = { slicers: [{ ...runtimeFor('2025-03-04').slicers[0], value: '2025-02-28' }] };
      const knownDays = ['2025-02-28', '2025-03-01', '2025-03-02', '2025-03-03', '2025-03-04'];
      const expectedDays = [null, '140.00', expected, null, null];
      const expectedRows = knownDays.map((date, index) => ({ day: date, metric_val: expectedDays[index] }));
      const dailyDraft = { ...draft, queryConfig: dailyConfig, runtime: dailyRange, presentation: { widgetType: 'line' } };
      const dailyPreview = await superAdmin('POST', '/api/widgets/preview', { body: dailyDraft });
      assert.deepEqual(dailyPreview.data.data, expectedRows);
      const { data: dailyWidget } = await superAdmin('POST', `/api/pages/${inventoryPage.id}/widgets`, { status: 201, body: {
        queryConfig: dailyConfig, title: `Daily stock ${policy}`, type: 'line'
      } });
      const dailySaved = { ...scope, widgetId: dailyWidget.id, runtime: dailyRange };
      const dailyDash = await superAdmin('POST', '/api/widgets/query-batch', { body: { ...scope, widgets: [{ id: dailyWidget.id }], runtime: dailyRange } });
      assert.deepEqual(dailyDash.data.results[dailyWidget.id].data, expectedRows);
      const { data: dailyReport } = await saveReport(`Daily stock ${policy}`, { baseTable: inventory, columnsJson: [
        { table: inventory, field: dateField }, { table: inventory, field: 'quantity', measureRevisionId: revision.id }
      ] });
      const window = '?asOf=2025-03-04&snapshotFrom=2025-02-28';
      const dailyReportQuery = await superAdmin('GET', `/api/reports/${dailyReport.id}/query${window}`);
      assert.equal(dailyReportQuery.data.totalCount, knownDays.length);
      assert.deepEqual(dailyReportQuery.data.data.map(row => [row[`${inventory}.${dateField}`], row[`${inventory}.quantity`]]),
        expectedRows.map(row => [row.day, row.metric_val]));
      for (const csv of [
        await superAdmin('POST', '/api/widgets/export', { body: dailySaved }),
        await superAdmin('GET', `/api/reports/${dailyReport.id}/export${window}`)
      ]) {
        assert.equal(csv.snapshotFrom, '2025-02-28');
        assert.deepEqual(csv.data.split('\n').slice(1), expectedRows.map(row => `"${row.day}","${row.metric_val ?? ''}"`));
      }
      if (policy === 'carryForward') {
        await superAdmin('GET', `/api/reports/${linked.id}/query?asOf=${day}&asOf=2025-03-01`, { status: 400 });
        await superAdmin('GET', `/api/reports/${dailyReport.id}/query?asOf=2025-05-01&snapshotFrom=2025-01-01`, { status: 409 });
        const { data: grouped } = await superAdmin('POST', '/api/widgets/preview', { body: { ...draft, presentation: { widgetType: 'table' },
          queryConfig: { ...queryConfig, dimensions: [{ table: inventory, field: 'warehouse', key: 'warehouse' }],
            filters: [{ table: inventory, field: 'state', operator: 'equals', value: 'open' }] }
        } });
        assert.deepEqual(grouped.data, [{ warehouse: 'west', metric_val: '40.00' }]);
        assert.deepEqual(grouped.filterContext.entries[1], {
          source: 'widget', stage: 'snapshotRows', field: `${inventory}.state`, operator: 'equals', value: 'open'
        });
      }
    }
  });

  await t.test('typed SQL parameters bind before aggregation and report the effective input by role', async t => {
    const threshold = '9007199254740992.01';
    const sql = `WITH selected AS (
      SELECT order_id FROM dm_payments WHERE payment_status = :state
    )
    SELECT COUNT(*) AS total, MIN(:amount) AS exact_amount, MIN(':unused') AS literal
    FROM selected WHERE :amount > 9007199254740992.00`;
    const sqlParameters = [
      { name: 'state', type: 'text', defaultValue: 'SUCCESS' },
      { name: 'amount', type: 'decimal', defaultValue: threshold }
    ];
    const exact = `${threshold}${'0'.repeat(28)}`;
    const body = { dashboardId: dashboard.id, sql, sqlParameters };
    const result = await superAdmin('POST', '/api/reports/sql-preview', { body });
    assert.deepEqual(result.data.data, [{ total: 16, exact_amount: exact, literal: ':unused' }]);
    const invalid = await superAdmin('POST', '/api/reports/sql-preview', { status: 400, body: { ...body,
      sqlParameters: [sqlParameters[0], { ...sqlParameters[1], defaultValue: '9e15' }]
    } });
    assert.equal(invalid.data.code, 'SQL_PARAMETER_REVIEW_REQUIRED');
    const { data: authored } = await saveReport('Named parameters', { customSql: sql, filtersJson: { sqlParameters } });
    assert.deepEqual((await superAdmin('GET', `/api/reports/${authored.id}/query`)).data.data, result.data.data);
    assert.equal((await superAdmin('GET', `/api/reports/${authored.id}/export`)).data.split('\n').at(-1), `"16","${exact}",":unused"`);
    const catalog = `/api/analytics-model/${dashboard.id}/sql-templates`;
    const template = { name: 'Payment scope', statement: sql, sqlParameters };
    const { data: firstRevision } = await superAdmin('POST', catalog, { status: 201, body: template });
    const updatedParameters = [{ ...sqlParameters[0], defaultValue: 'PENDING' }, sqlParameters[1]];
    const { data: secondRevision } = await superAdmin('POST', catalog, { status: 201, body: { ...template, sqlParameters: updatedParameters } });
    assert.equal(firstRevision.revision, 1);
    assert.equal(secondRevision.revision, 2);
    assert.deepEqual((await superAdmin('GET', catalog)).data.map(revision => revision.id), [secondRevision.id, firstRevision.id]);
    await admin('GET', catalog, { status: 403 });
    const sqlTemplateRevisionId = firstRevision.id;
    const pinned = { sqlParameters, sqlTemplateRevisionId };
    const { data: pinnedReport } = await saveReport('Pinned payment scope', { customSql: sql, filtersJson: pinned });
    const pinnedPreview = await superAdmin('POST', '/api/reports/sql-preview', { body: { ...body, sqlTemplateRevisionId } });
    assert.deepEqual(pinnedPreview.data.data, result.data.data);
    const revisionTwoPreview = await superAdmin('POST', '/api/reports/sql-preview', { body: {
      ...body, sqlTemplateRevisionId: secondRevision.id, sqlParameters: updatedParameters
    } });
    assert.equal(revisionTwoPreview.data.data[0].total, 1);
    assert.deepEqual((await superAdmin('GET', `/api/reports/${pinnedReport.id}/query`)).data.data, result.data.data);
    assert.equal((await superAdmin('GET', `/api/reports/${pinnedReport.id}/export`)).data.split('\n').at(-1), `"16","${exact}",":unused"`);
    await superAdmin('PUT', `/api/reports/${pinnedReport.id}`, { status: 422, body: {
      filtersJson: { sqlParameters: updatedParameters, sqlTemplateRevisionId }
    } });

    const { data: sqlPage } = await superAdmin('POST', '/api/pages', { status: 201, body: {
      dashboardId: dashboard.id, name: 'Parameterized payments',
      slicers: [{ id: 'payment-state', type: 'dropdown', table: 'payments', field: 'payment_status', label: 'Payment status' }]
    } });
    const scope = { dashboardId: dashboard.id, pageId: sqlPage.id };
    const queryConfig = { baseTable: 'custom_sql', customSql: sql, valueField: 'total', sqlTemplateRevisionId,
      sqlParameters: [{ ...sqlParameters[0], binding: { table: 'payments', field: 'payment_status', part: 'value' } }, sqlParameters[1]] };
    const { data: widget } = await superAdmin('POST', `/api/pages/${sqlPage.id}/widgets`, { status: 201, body: {
      queryConfig, title: 'Payment status count', type: 'kpi'
    } });
    const runtime = { slicers: [{ table: 'payments', field: 'payment_status', operator: 'in', value: ['PENDING'] }] };
    const draft = { dashboardId: dashboard.id, queryConfig, runtime, presentation: { widgetType: 'kpi' } };
    const preview = await superAdmin('POST', '/api/widgets/preview', { body: draft });
    const batch = await superAdmin('POST', '/api/widgets/query-batch', { body: { ...scope, widgets: [{ id: widget.id }], runtime } });
    const saved = { ...scope, widgetId: widget.id, runtime };
    assert.equal(Object.values(preview.data.data[0])[0], 1);
    assert.deepEqual(batch.data.results[widget.id].data, preview.data.data);
    const pageSelection = { source: 'page', stage: 'sqlInput', parameter: 'state', field: 'payments.payment_status', value: 'PENDING' };
    assert.deepEqual(preview.data.filterContext, { authoredSql: true, entries: [
      pageSelection, { source: 'sqlDefault', stage: 'sqlInput', parameter: 'amount', value: threshold }
    ] });
    assert.deepEqual(batch.data.results[widget.id].filterContext, preview.data.filterContext);
    assert.equal((await superAdmin('POST', '/api/widgets/export', { body: saved })).data.split('\n').at(-1), '"1"');
    const defaults = await superAdmin('POST', '/api/widgets/query', { body: { ...saved, runtime: {} } });
    assert.equal(Object.values(defaults.data.data[0])[0], 16);
    assert.deepEqual(defaults.data.filterContext.entries[0], { source: 'sqlDefault', stage: 'sqlInput', parameter: 'state', value: 'SUCCESS' });
    const { data: grant } = await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: dashboard.id, userId: account.id, permissions: { read: true } }
    });
    t.after(() => superAdmin('DELETE', `/api/assignments/${grant.id}`));
    const viewer = await admin('POST', '/api/widgets/query', { body: saved });
    assert.deepEqual(viewer.data.filterContext.entries, [
      pageSelection, { source: 'sqlDefault', stage: 'sqlInput', parameter: 'amount', redacted: true }
    ]);
    const viewerDefaults = await admin('POST', '/api/widgets/query-batch', { body: { ...scope, widgets: [{ id: widget.id }] } });
    assert.deepEqual(viewerDefaults.data.results[widget.id].filterContext.entries, [
      { source: 'sqlDefault', stage: 'sqlInput', parameter: 'state', redacted: true },
      { source: 'sqlDefault', stage: 'sqlInput', parameter: 'amount', redacted: true }
    ]);
    const multiple = { slicers: [{ ...runtime.slicers[0], value: ['PENDING', 'SUCCESS'] }] };
    await superAdmin('POST', '/api/widgets/export', { status: 400, body: { ...saved, runtime: multiple } });
  });

  await t.test('BI-09 blocks disconnected active filters across preview, saved widgets and CSV', async t => {
    const { data: filterPage } = await superAdmin('POST', '/api/pages', { body: {
      dashboardId: dashboard.id, name: 'Incompatible filter',
      slicers: [{ id: 'order-status', type: 'dropdown', table: 'orders', field: 'status', label: 'Order status' }]
    }, status: 201 });
    t.after(() => superAdmin('DELETE', `/api/pages/${filterPage.id}`));
    const queryConfig = { ...shipmentQuery, limit: 1 };
    const { data: widget } = await superAdmin('POST', `/api/pages/${filterPage.id}/widgets`, { body: {
      title: 'Unrelated Shipments', type: 'table', queryConfig
    }, status: 201 });
    const { data: relatedWidget } = await superAdmin('POST', `/api/pages/${filterPage.id}/widgets`, { body: {
      title: 'Orders per status', type: 'kpi', queryConfig: {
        baseTable: 'orders', metrics: [{ key: 'total', table: 'orders', field: 'id', function: 'COUNT' }]
      }
    }, status: 201 });
    const runtime = { slicers: [{ table: 'orders', field: 'status', operator: 'in', value: ['SHIPPED'] }] };
    const draft = { dashboardId: dashboard.id, queryConfig, presentation: { widgetType: 'table' }, runtime };
    const scope = { dashboardId: dashboard.id, pageId: filterPage.id };
    const saved = { ...scope, widgetId: widget.id, runtime };
    const message = /cannot apply these filters: orders\.status/;
    for (const [path, body] of [['preview', draft], ['preview/export', draft], ['query', saved], ['export', saved]]) {
      const { data } = await superAdmin('POST', `/api/widgets/${path}`, { body, status: 400 });
      assert.match(data.error, message);
      assert.equal(data.data, undefined);
    }
    const { data: diagnostics } = await superAdmin('POST', '/api/widgets/preview/sql', { body: draft });
    assert.deepEqual(diagnostics.unappliedFilters, ['orders.status']);
    const { data: batch } = await superAdmin('POST', '/api/widgets/query-batch', { body: {
      ...scope, widgets: [{ id: widget.id }, { id: relatedWidget.id }], runtime
    } });
    assert.match(batch.results[widget.id].error, message);
    assert.deepEqual(batch.results[widget.id].data, []);
    assert.equal(batch.results[widget.id].filterContext, undefined);
    const [[oracle]] = await db.query("SELECT COUNT(*) AS total FROM sample_ecommerce_db.orders WHERE status='SHIPPED'");
    assert.deepEqual(batch.results[relatedWidget.id].data, [{ total: oracle.total }]);
    const { data: unfiltered } = await superAdmin('POST', '/api/widgets/query', { body: { ...saved, runtime: {} } });
    assert.deepEqual(unfiltered.data, [{ shipment: 'Shipment 1' }]);
    const { data: grant } = await superAdmin('POST', '/api/assignments', { body: {
      dashboardId: dashboard.id, userId: account.id, permissions: { read: true, export: true, detail: false }
    } });
    t.after(() => superAdmin('DELETE', `/api/assignments/${grant.id}`));
    await admin('POST', '/api/widgets/query', { body: { ...saved, runtime: {} } });
    await admin('GET', `/api/query/${dashboard.id}/orders`, { status: 403 });
    await admin('GET', `/api/query/${dashboard.id}/orders/export`, { status: 403 });
    const { data: dashboardDetails } = await admin('GET', `/api/dashboards/${dashboard.id}`);
    assert.equal(dashboardDetails.connection, null);
    assert.deepEqual(dashboardDetails.models, []);
  });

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

  await t.test('SQL KPIs require an explicit alias and a scalar result across preview, dashboard and CSV', async () => {
    const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM sample_ecommerce_db.payments');
    assert.equal(total, 18);
    const [counts] = await db.query(`SELECT payment_status, COUNT(*) AS payment_count
      FROM sample_ecommerce_db.payments GROUP BY payment_status ORDER BY payment_status`);
    assert.deepEqual(counts.map(row => [row.payment_status, row.payment_count]), [['PENDING', 1], ['REFUNDED', 1], ['SUCCESS', 16]]);

    const groupedSql = `WITH counts AS (SELECT payment_status, COUNT(*) AS payment_count
      FROM dm_payments GROUP BY payment_status) SELECT payment_status, payment_count FROM counts`;
    const scalarSql = 'SELECT -999 AS other_number, COUNT(*) AS payment_count FROM dm_payments';
    const config = (customSql, valueField = 'payment_count') => ({
      baseTable: 'custom_sql', customSql, valueField, limit: 1,
      metrics: [{ key: 'total', table: 'custom_sql', field: 'payment_count', label: 'Payment count', function: 'NONE' }]
    });
    const preview = (queryConfig, runtime = {}) => ({ dashboardId: dashboard.id, queryConfig, runtime, presentation: { widgetType: 'kpi' } });
    const saved = widgetId => ({ ...savedPage, widgetId });
    const save = (queryConfig, type = 'kpi') => ({ title: 'Payments KPI', type, queryConfig });
    const mismatch = /returns more than one row/;

    const { data: grant } = await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: dashboard.id, userId: account.id, permissions: { read: true, export: false } }
    });
    const { data: valid } = await saveWidget('Selected count', 'kpi', config(scalarSql));
    await admin('POST', '/api/widgets/preview', { body: preview(config(scalarSql)), status: 403 });
    await admin('POST', '/api/widgets/export', { body: saved(valid.id), status: 403 });
    await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: dashboard.id, userId: account.id, permissions: { read: true, export: true } }
    });

    const cases = [
      { widget: valid, sql: scalarSql, rows: [{ total }], csv: `\n"${total}"` },
      { sql: `${groupedSql} ORDER BY payment_count DESC, payment_status ASC LIMIT 1`, rows: [{ total: 16 }], csv: '\n"16"' },
      { sql: 'SELECT paid_amount AS payment_count FROM dm_payments WHERE order_id = -1', rows: [], csv: '' },
      { sql: 'SELECT SUM(paid_amount) AS payment_count FROM dm_payments WHERE order_id = -1', rows: [{ total: null }], csv: '\n""' },
      { sql: 'SELECT COUNT(*) AS payment_count FROM dm_payments WHERE order_id = -1', rows: [{ total: 0 }], csv: '\n"0"' }
    ];
    for (const [index, scenario] of cases.entries()) {
      const queryConfig = config(scenario.sql);
      const [oracle] = await db.query(`SELECT payment_count FROM (${scenario.sql.replaceAll('FROM dm_payments', 'FROM sample_ecommerce_db.payments')}) AS payment_oracle`);
      assert.deepEqual(oracle.map(row => ({ total: row.payment_count == null ? null : Number(row.payment_count) })), scenario.rows);
      const widget = scenario.widget ?? (await saveWidget(`Scalar payment case ${index}`, 'kpi', queryConfig)).data;
      const draft = preview(queryConfig);
      const { data: previewResult } = await superAdmin('POST', '/api/widgets/preview', { body: draft });
      const { data: savedResult } = await admin('POST', '/api/widgets/query', { body: saved(widget.id) });
      const { data: batch } = await admin('POST', '/api/widgets/query-batch', {
        body: { ...savedPage, widgets: [{ id: widget.id }] }
      });
      for (const result of [previewResult, savedResult, batch.results[widget.id]]) {
        assert.deepEqual(result.data, scenario.rows);
        assert.equal(result.totalCount, scenario.rows.length);
        assert.equal(result.columns[0].name, 'payment_count');
      }
      const previewCsv = await superAdmin('POST', '/api/widgets/preview/export', { body: draft });
      const savedCsv = await admin('POST', '/api/widgets/export', { body: saved(widget.id) });
      assert.match(savedCsv.disposition, /attachment/);
      assert.equal(previewCsv.data, `"Payment count"${scenario.csv}`);
      assert.equal(savedCsv.data, previewCsv.data);
    }

    const { valueField, ...withoutAlias } = config(scalarSql);
    for (const [queryConfig, errorPattern] of [
      [config(groupedSql), mismatch],
      [{ ...config(groupedSql), metrics: [] }, mismatch],
      [withoutAlias, /explicit value alias/],
      [config(scalarSql, 'renamed_count'), /does not return its selected value alias/]
    ]) {
      // Viewer options cannot narrow a grouped query to one row and make it pass.
      const draft = preview(queryConfig, { limit: 1, page: 2, search: 'PENDING', includeTotal: false });
      const invalidPreview = await superAdmin('POST', '/api/widgets/preview', { body: draft, status: 400 });
      const invalidCsv = await superAdmin('POST', '/api/widgets/preview/export', { body: draft, status: 400 });
      const invalidSave = await superAdmin('POST', `/api/pages/${page.id}/widgets`, { body: save(queryConfig), status: 400 });
      for (const result of [invalidPreview, invalidCsv, invalidSave]) assert.match(result.data.error, errorPattern);
      assert.equal(invalidCsv.disposition, null);
    }
    const failedUpdate = await superAdmin('PUT', `/api/pages/widgets/${valid.id}`, { body: save(config(groupedSql)), status: 400 });
    assert.match(failedUpdate.data.error, mismatch);
    assert.deepEqual((await admin('POST', '/api/widgets/query', { body: saved(valid.id) })).data.data, [{ total }]);
    assert.equal((await admin('POST', '/api/widgets/export', { body: saved(valid.id) })).data, '"Payment count"\n"18"');

    // Simulate a definition saved before BI-04 with the current API now enforcing the rule.
    const legacyId = randomUUID();
    const [legacy] = await db.execute(`INSERT INTO dashboard_widgets
      (id, pageId, title, type, layoutJson, queryConfigJson, visualConfigJson, createdAt, updatedAt)
      VALUES (?, ?, 'Legacy grouped KPI', 'kpi', '{}', ?, '{}', NOW(), NOW())`,
    [legacyId, page.id, JSON.stringify(config(groupedSql))]);
    assert.equal(legacy.affectedRows, 1);
    const invalidSaved = await admin('POST', '/api/widgets/query', { body: saved(legacyId), status: 400 });
    const invalidExport = await admin('POST', '/api/widgets/export', { body: saved(legacyId), status: 400 });
    assert.match(invalidSaved.data.error, mismatch);
    assert.match(invalidExport.data.error, mismatch);
    assert.equal(invalidExport.disposition, null);
    const { data: batch } = await admin('POST', '/api/widgets/query-batch', {
      body: { ...savedPage, widgets: [{ id: legacyId }, { id: valid.id }] }
    });
    assert.match(batch.results[legacyId].error, mismatch);
    assert.deepEqual(batch.results[legacyId].data, []);
    assert.deepEqual(batch.results[valid.id].data, [{ total }]);
    await superAdmin('PUT', `/api/pages/widgets/${legacyId}`, { body: save(config(scalarSql)) });
    assert.deepEqual((await admin('POST', '/api/widgets/query', { body: saved(legacyId) })).data.data, [{ total }]);
    assert.equal((await admin('POST', '/api/widgets/export', { body: saved(legacyId) })).data, '"Payment count"\n"18"');

    const chartConfig = {
      ...config(groupedSql), limit: 20, labelField: 'payment_status',
      dimensions: [{ key: 'status', table: 'custom_sql', field: 'payment_status', label: 'Payment status' }]
    };
    const tableConfig = { baseTable: 'custom_sql', customSql: groupedSql };
    const runtime = { sortBy: 'payment_status', sortOrder: 'ASC' };
    const expectedCsvRows = counts.map(row => `"${row.payment_status}","${row.payment_count}"`);
    for (const [type, queryConfig, expected] of [
      ['bar', chartConfig, counts.map(row => ({ status: row.payment_status, total: row.payment_count }))],
      ['table', tableConfig, counts]
    ]) {
      const draft = { ...preview(queryConfig, runtime), presentation: { widgetType: type } };
      const widget = (await saveWidget(`Grouped SQL ${type}`, type, queryConfig)).data;
      assert.deepEqual((await superAdmin('POST', '/api/widgets/preview', { body: draft })).data.data, expected);
      assert.deepEqual((await admin('POST', '/api/widgets/query', { body: { ...saved(widget.id), runtime } })).data.data, expected);
      const csv = await admin('POST', '/api/widgets/export', { body: { ...saved(widget.id), runtime } });
      assert.deepEqual(csv.data.split('\n').slice(1), expectedCsvRows);
    }
    const authoredReport = (await saveReport('Grouped SQL payment report', tableConfig)).data;
    const scopedTable = { ...tableConfig, sqlFilterBindings: [{ table: 'payments', field: 'payment_status', output: 'payment_status', kind: 'text' }] };
    const scopedDraft = { ...preview(scopedTable, {
      slicers: [{ table: 'payments', field: 'payment_status', operator: 'in', value: ['SUCCESS'] }]
    }), presentation: { widgetType: 'table' } };
    const matching = counts.filter(row => row.payment_status === 'SUCCESS');
    const scopedPreview = await superAdmin('POST', '/api/widgets/preview', { body: scopedDraft });
    assert.deepEqual(scopedPreview.data.data, matching);
    assert.deepEqual(scopedPreview.data.filterContext.entries, [{
      source: 'page', stage: 'sqlOutput', field: 'payments.payment_status', output: 'payment_status', operator: 'in', value: ['SUCCESS']
    }]);
    assert.deepEqual((await superAdmin('POST', '/api/widgets/preview/export', { body: scopedDraft })).data.split('\n').slice(1),
      matching.map(row => `"${row.payment_status}","${row.payment_count}"`));
    const sort = '?sortBy=payment_status&sortOrder=ASC';
    const studio = await superAdmin('POST', '/api/reports/sql-preview', { body: { dashboardId: dashboard.id, sql: groupedSql, ...runtime } });
    assert.deepEqual(studio.data.data, counts);
    assert.deepEqual((await superAdmin('GET', `/api/reports/${authoredReport.id}/query${sort}`)).data.data, counts);
    assert.deepEqual((await superAdmin('GET', `/api/reports/${authoredReport.id}/export${sort}`)).data.split('\n').slice(1), expectedCsvRows);
    await superAdmin('DELETE', `/api/assignments/${grant.id}`);
  });

  await t.test('BI-05 reconciles all four enrollment assets and restricts SQL preview, queries, and CSV', async t => {
    await db.query(`CREATE DATABASE ${mysql.escapeId(enrollmentDatabase)}`);
    await db.query(`GRANT SELECT ON ${mysql.escapeId(enrollmentDatabase)}.* TO 'dashmint_reader'@'127.0.0.1'`);
    const fixtureUrl = new URL(platformUrl);
    fixtureUrl.pathname = `/${enrollmentDatabase}`;
    const fixture = await mysql.createConnection(fixtureUrl.href);
    t.after(() => fixture.end());
    await fixture.query('CREATE TABLE orders (id INT PRIMARY KEY, billing_email VARCHAR(80))');
    await fixture.query('CREATE TABLE order_items (order_id INT, product_id INT)');
    await fixture.query('CREATE TABLE frontend_products (id INT PRIMARY KEY, partnerid INT)');
    await fixture.query('CREATE TABLE payments (order_id INT, created_at DATETIME(6), refund_status VARCHAR(24))');
    await fixture.query('INSERT INTO frontend_products VALUES (1, 8), (2, 8), (267, 8)');
    const [[{ fy }]] = await fixture.query(`SELECT YEAR(CURDATE()) - IF(MONTH(CURDATE()) < 4, 1, 0) AS fy`);
    for (const [index, year] of [...new Set([2026, fy])].entries()) {
      const seed = [
        [' Learner-A@example.test ', 1, `${year}-04-05 10:00:00`, null],
        ['learner-a@example.test', 1, `${year}-05-02 11:00:00`, 'partial'],
        ['learner-a@example.test', 2, `${year}-05-02 12:00:00`, 'partial'],
        ['learner-b@example.test', 1, `${year}-05-03 11:00:00`, null],
        ['learner-c@example.test', 1, `${year}-06-01 11:00:00`, 'full'],
        ['learner-d@example.test', 267, `${year}-06-03 11:00:00`, null],
        ['', 1, `${year}-06-02 11:00:00`, null],
        ['learner-e@example.test', 1, `${Math.min(2026, fy) - 1}-03-31 23:59:59`, null],
        ['learner-e@example.test', 1, `${year}-04-01 00:00:00`, null]
      ];
      for (const [offset, [email, product, date, refund]] of seed.entries()) {
        const id = index * 100 + offset + 1;
        const identity = email ? `${year}-${email.trim()} ` : email;
        await fixture.execute('INSERT INTO orders VALUES (?, ?)', [id, offset === 1 ? identity.toUpperCase() : ` ${identity}`]);
        await fixture.execute('INSERT INTO order_items VALUES (?, ?)', [id, product]);
        await fixture.execute('INSERT INTO payments VALUES (?, ?, ?)', [id, date, refund]);
      }
    }
    // Use the actual rollout artifact with the same definer boundary as production.
    await fixture.query(await readFile(new URL('../../docs/audit/sql/ifacet-enrollment-v1.sql', import.meta.url), 'utf8'));
    await grantApprovedSqlFixture(db, sqlFixtures[enrollmentSourceId]);
    const { data: newSource } = await superAdmin('POST', '/api/data-sources', {
      status: 201, body: { name: 'Enrollment fixture', host: '127.0.0.1', port: Number(platformUrl.port),
        username: 'dashmint_reader', password: fixturePassword, database: enrollmentDatabase }
    });
    await db.execute('UPDATE data_sources SET id = ? WHERE id = ?', [enrollmentSourceId, newSource.id]);
    await superAdmin('POST', `/api/data-sources/${enrollmentSourceId}/introspect`, { body: {} });
    const { data: savedDashboard } = await superAdmin('POST', '/api/dashboards', {
      status: 201, body: { name: 'Enrollment BI-05', dataSourceId: enrollmentSourceId }
    });
    const dashboardId = savedDashboard.id;
    t.after(() => superAdmin('DELETE', `/api/dashboards/${dashboardId}`));
    const { data: enrollmentPage } = await superAdmin('POST', '/api/pages', {
      status: 201, body: { dashboardId, name: 'Enrollment trends' }
    });
    const pageId = enrollmentPage.id;
    const rawInput = `SELECT MIN(p.created_at) first_at FROM orders o
      JOIN order_items oi ON o.id = oi.order_id JOIN frontend_products fp ON fp.id = oi.product_id
      JOIN payments p ON p.order_id = o.id WHERE NULLIF(TRIM(o.billing_email), '') IS NOT NULL
      AND oi.product_id <> 267 AND COALESCE(p.refund_status, 'partial') = 'partial'
      GROUP BY LOWER(TRIM(o.billing_email)), oi.product_id`;
    const legacyTotal = `SELECT COUNT(*) total_orders FROM (${rawInput}) grouped
      WHERE first_at BETWEEN '2026-04-01 00:00:00' AND '2027-03-31 23:59:59'`;
    const legacyMonthly = `SELECT DATE_FORMAT(first_at, '%b') AS month, DATE_FORMAT(first_at, '%Y-%m') AS month_key, COUNT(*) AS orders
      FROM (${rawInput}) grouped WHERE first_at >= '${fy}-04-01' AND first_at < '${fy + 1}-04-01'
      GROUP BY month_key, month ORDER BY month_key`;
    const [expectedTotal] = await fixture.query(legacyTotal);
    const [expectedMonthly] = await fixture.query(legacyMonthly);
    assert.deepEqual(expectedTotal, [{ total_orders: 3 }]);
    assert.deepEqual(expectedMonthly, [{ month: 'Apr', month_key: `${fy}-04`, orders: 1 }, { month: 'May', month_key: `${fy}-05`, orders: 2 }]);

    const affected = [
      { kind: 'report', title: 'Total Unique Enrollments', legacy: legacyTotal, replacement: totalSql, expected: expectedTotal },
      { kind: 'report', title: 'Monthly Enrollment Trend', legacy: legacyMonthly, replacement: monthlySql, expected: expectedMonthly },
      { kind: 'widget', title: 'Monthly Enrollment Trend', legacy: legacyMonthly, replacement: monthlySql, expected: expectedMonthly },
      { kind: 'widget', title: 'Monthly Enrollment Trend - FY 2026-27', legacy: legacyMonthly, replacement: monthlySql, expected: expectedMonthly }
    ];
    const widgetConfig = customSql => ({ baseTable: 'custom_sql', customSql, labelField: 'month', valueField: 'orders',
      dimensions: [{ key: 'month', table: 'custom_sql', field: 'month' }],
      metrics: [{ key: 'orders', table: 'custom_sql', field: 'orders', function: 'NONE' }] });
    const reportPreview = (sql, status = 200) => superAdmin('POST', '/api/reports/sql-preview', { body: { dashboardId, sql }, status });
    const requestFor = id => ({ dashboardId, pageId, widgetId: id });
    const confirmBlocked = result => {
      assert.equal(result.data.code, 'SQL_SOURCE_REVIEW_REQUIRED');
      assert.equal(result.disposition, null);
      assert.doesNotMatch(JSON.stringify(result.data), /billing_email|example\.test/i);
    };
    confirmBlocked(await reportPreview(legacyTotal, 400));
    confirmBlocked(await reportPreview('SELECT billing_email FROM orders', 400));
    confirmBlocked(await superAdmin('POST', '/api/reports', { body: { dashboardId, name: 'Invalid hidden dependency', customSql: legacyTotal }, status: 422 }));
    confirmBlocked(await superAdmin('POST', `/api/pages/${pageId}/widgets`, {
      body: { title: 'Invalid hidden dependency', type: 'bar', queryConfig: widgetConfig(legacyMonthly) }, status: 422
    }));
    confirmBlocked(await superAdmin('POST', '/api/widgets/preview/export', { body: { dashboardId, queryConfig: widgetConfig(legacyMonthly) }, status: 400 }));

    await superAdmin('POST', '/api/assignments', { body: { dashboardId, userId: account.id, permissions: { read: true, export: true } } });
    for (const asset of affected) {
      asset.id = randomUUID();
      if (asset.kind === 'report') {
        await db.execute(`INSERT INTO reports (id,dashboardId,name,baseTable,customSql,columnsJson,joinsJson,filtersJson,createdAt,updatedAt)
          VALUES (?, ?, ?, 'custom_sql', ?, '[]', '[]', '[]', NOW(), NOW())`, [asset.id, dashboardId, asset.title, asset.legacy]);
        await shareReport(asset.id, asset.replacement === totalSql);
        confirmBlocked(await admin('GET', `/api/reports/${asset.id}/query`, { status: 409 }));
        if (asset.replacement === totalSql) confirmBlocked(await admin('GET', `/api/reports/${asset.id}/export`, { status: 409 }));
      } else {
        await db.execute(`INSERT INTO dashboard_widgets (id,pageId,title,type,layoutJson,queryConfigJson,visualConfigJson,createdAt,updatedAt)
          VALUES (?, ?, ?, 'bar', '{}', ?, '{}', NOW(), NOW())`, [asset.id, pageId, asset.title, JSON.stringify(widgetConfig(asset.legacy))]);
        confirmBlocked(await admin('POST', '/api/widgets/query', { body: requestFor(asset.id), status: 400 }));
        confirmBlocked(await admin('POST', '/api/widgets/export', { body: requestFor(asset.id), status: 400 }));
      }
      assert.deepEqual((await reportPreview(asset.replacement)).data.data, asset.expected, `reconciled ${asset.kind} ${asset.title}`);
    }
    const grants = async () => (await db.execute(`SELECT id, reportId, userId, canExport FROM report_assignments
      WHERE reportId IN (?, ?) ORDER BY reportId`, [affected[0].id, affected[1].id]))[0];
    const [dashboardGrantsBefore] = await db.execute('SELECT * FROM dashboard_assignments WHERE dashboardId = ?', [dashboardId]);
    const reportGrantsBefore = await grants();

    // Switch the four fixture definitions only after every result reconciles.
    for (const asset of affected) {
      if (asset.kind === 'report') {
        await superAdmin('PUT', `/api/reports/${asset.id}`, { body: { customSql: asset.replacement } });
        assert.deepEqual((await admin('GET', `/api/reports/${asset.id}/query`)).data.data, asset.expected);
        if (asset.replacement === totalSql) assert.equal((await admin('GET', `/api/reports/${asset.id}/export`)).data, '"Total Orders"\n"3"');
        else await admin('GET', `/api/reports/${asset.id}/export`, { status: 403 });
      } else {
        await superAdmin('PUT', `/api/pages/widgets/${asset.id}`, { body: { queryConfig: widgetConfig(asset.replacement) } });
        const expected = asset.expected.map(({ month, orders }) => ({ month, orders }));
        const preview = { dashboardId, queryConfig: widgetConfig(asset.replacement) };
        assert.deepEqual((await superAdmin('POST', '/api/widgets/preview', { body: preview })).data.data, expected);
        const batch = await admin('POST', '/api/widgets/query-batch', { body: { dashboardId, pageId, widgets: [{ id: asset.id }] } });
        assert.deepEqual(batch.data.results[asset.id].data, expected);
        const csv = await admin('POST', '/api/widgets/export', { body: requestFor(asset.id) });
        assert.equal(csv.data, '"month","orders"\n"Apr","1"\n"May","2"');
        assert.equal((await superAdmin('POST', '/api/widgets/preview/export', { body: preview })).data, csv.data);
      }
    }
    assert.deepEqual(await grants(), reportGrantsBefore);
    assert.deepEqual((await db.execute('SELECT * FROM dashboard_assignments WHERE dashboardId = ?', [dashboardId]))[0], dashboardGrantsBefore);

    // A broadened MySQL grant invalidates the effective policy, even on pooled connections.
    await db.query(`GRANT SELECT ON ${mysql.escapeId(`${enrollmentDatabase}.orders`)} TO 'enrollment_sql_reader'@'127.0.0.1'`);
    try {
      confirmBlocked(await reportPreview(totalSql, 400));
      confirmBlocked(await admin('GET', `/api/reports/${affected[0].id}/export`, { status: 409 }));
    } finally {
      await db.query(`REVOKE SELECT ON ${mysql.escapeId(`${enrollmentDatabase}.orders`)} FROM 'enrollment_sql_reader'@'127.0.0.1'`);
    }
    await db.execute(`INSERT INTO schema_models (id, dataSourceId, name, displayName, isVisible, createdAt, updatedAt)
      VALUES (UUID(), ?, ?, 'Enrollment report view', FALSE, NOW(), NOW()) ON DUPLICATE KEY UPDATE isVisible = FALSE`, [enrollmentSourceId, enrollmentView]);
    confirmBlocked(await reportPreview(totalSql, 400));
    await db.execute('UPDATE schema_models SET isVisible = TRUE WHERE dataSourceId = ? AND name = ?', [enrollmentSourceId, enrollmentView]);
    assert.deepEqual((await reportPreview(totalSql)).data.data, expectedTotal);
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
          const trace = preview.filterContext.entries;
          assert.deepEqual(batch.results[widgetId].filterContext.entries, trace);
          assert.equal(trace.length, 2);
          assert.ok(trace.every(entry => entry.stage === (widgetId === orderKpi.id ? 'relatedRows' : 'sameLine') &&
            entry.path[0] === 'order_items.order_id → orders.id'));
          assert.equal(trace.find(entry => entry.field === 'order_items.product_id').source, runtime.crossFilters ? 'crossVisual' : 'page');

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

  await t.test('BI-06 rejects ambiguous filter paths and applies approved roles across preview, dashboard and CSV', async t => {
    const customerUrl = new URL(platformUrl);
    customerUrl.pathname = '/sample_ecommerce_db';
    const fixture = await mysql.createConnection(customerUrl.href);
    t.after(() => fixture.end());
    const statements = [
      'CREATE TABLE qa_path_orders (id INT PRIMARY KEY, label VARCHAR(30), amount DECIMAL(8,2))',
      'CREATE TABLE qa_path_payments (id INT PRIMARY KEY, order_id INT, mode VARCHAR(12), FOREIGN KEY (order_id) REFERENCES qa_path_orders(id))',
      `CREATE TABLE qa_path_emi (id INT PRIMARY KEY, order_id INT, payment_id INT, amount DECIMAL(8,2), state VARCHAR(12),
        FOREIGN KEY (order_id) REFERENCES qa_path_orders(id), FOREIGN KEY (payment_id) REFERENCES qa_path_payments(id))`,
      `CREATE TABLE qa_path_transfers (id INT PRIMARY KEY, source_id INT, destination_id INT, state VARCHAR(12), tier VARCHAR(12),
        FOREIGN KEY (source_id) REFERENCES qa_path_orders(id), FOREIGN KEY (destination_id) REFERENCES qa_path_orders(id))`,
      `CREATE TABLE qa_path_adjustments (id INT PRIMARY KEY, emi_id INT, payment_id INT, state VARCHAR(12),
        FOREIGN KEY (emi_id) REFERENCES qa_path_emi(id), FOREIGN KEY (payment_id) REFERENCES qa_path_payments(id))`,
      'CREATE TABLE qa_path_locations (tenant_id INT, id INT, label VARCHAR(30), PRIMARY KEY (tenant_id, id))',
      `CREATE TABLE qa_path_visits (id INT PRIMARY KEY, tenant_id INT, location_id INT,
        FOREIGN KEY (tenant_id, location_id) REFERENCES qa_path_locations(tenant_id, id))`,
      "INSERT INTO qa_path_orders VALUES (101, 'A', 100.00), (202, 'B', 40.00), (303, 'C', 25.00)",
      "INSERT INTO qa_path_payments VALUES (1, 101, 'card'), (2, 202, 'card')",
      "INSERT INTO qa_path_emi VALUES (1, 101, 2, 100.00, 'ready'), (2, 202, 1, 40.00, 'ready'), (3, 101, 1, 25.00, 'ready')",
      "INSERT INTO qa_path_transfers VALUES (1, 101, 202, 'moved', 'gold'), (2, 101, 303, 'moved', 'silver'), (3, 202, 303, 'queued', 'gold')",
      "INSERT INTO qa_path_adjustments VALUES (1, 1, 1, 'applied')",
      "INSERT INTO qa_path_locations VALUES (1, 4, 'North'), (2, 4, 'South')",
      'INSERT INTO qa_path_visits VALUES (1, 1, 4), (2, 2, 4)'
    ];
    for (const sql of statements) await fixture.query(sql);
    await superAdmin('POST', `/api/data-sources/${source.id}/introspect`, { body: {} });

    const { data: pathDashboard } = await superAdmin('POST', '/api/dashboards', {
      status: 201, body: { name: 'BI-06 filter-path fixture', dataSourceId: source.id }
    });
    t.after(() => superAdmin('DELETE', `/api/dashboards/${pathDashboard.id}`));
    const fields = [
      ['qa_path_orders', 'label'], ['qa_path_emi', 'state'],
      ['qa_path_transfers', 'state'], ['qa_path_transfers', 'tier'], ['qa_path_locations', 'label'],
      ['qa_path_payments', 'mode'], ['qa_path_adjustments', 'state']
    ];
    const { data: pathPage } = await superAdmin('POST', '/api/pages', {
      status: 201, body: { dashboardId: pathDashboard.id, name: 'Related filters', slicers: fields.map(([table, field]) =>
        ({ id: `${table}.${field}`, type: 'dropdown', table, field, label: field })) }
    });
    const scope = { dashboardId: pathDashboard.id, pageId: pathPage.id };
    const save = (title, type, queryConfig, status = 201) => superAdmin('POST', `/api/pages/${pathPage.id}/widgets`, { status, body: { title, type, queryConfig } });
    const preview = (queryConfig, runtime) => ({ dashboardId: scope.dashboardId, queryConfig, runtime });
    const saved = (widgetId, runtime) => ({ ...scope, widgetId, runtime });
    const sum = table => ({ baseTable: table, metrics: [{ key: 'total', table, field: 'amount', function: 'SUM' }] });
    const rel = (fromTable, fromColumn, toTable, toColumn = 'id') => ({ fromTable, fromColumn, toTable, toColumn });
    const order = 'qa_path_orders';
    const emi = 'qa_path_emi';
    const payment = 'qa_path_payments';
    const transfer = 'qa_path_transfers';
    const direct = rel(emi, 'order_id', order);
    const through = [rel(emi, 'payment_id', payment), rel(payment, 'order_id', order)];
    const outgoing = rel(transfer, 'source_id', order);
    const incoming = rel(transfer, 'destination_id', order);
    const binding = (table, field, direction, relations) => ({ table, field, direction, relations });
    const option = (table, field, value) => ({ table, field, operator: 'in', value: [value] });
    const { data: chart } = await save('Orders by label', 'bar', {
      ...sum(order), dimensions: [{ key: 'label', table: order, field: 'label' }]
    });
    const runtime = { crossFilters: [{ table: order, field: 'label', operator: 'equals', value: 'A', sourceWidgetId: chart.id }] };
    const directQuery = { ...sum(emi), filterPathBindings: [binding(order, 'label', 'forward', [direct])] };
    const paymentQuery = { ...sum(emi), filterPathBindings: [binding(order, 'label', 'forward', through)] };
    const staleQuery = { ...sum(emi), filterPathBindings: [binding(order, 'label', 'forward', [rel(emi, 'id', order)])] };
    assert.match((await save('Missing relation', 'kpi', staleQuery, 400)).data.error, /invalid or no longer available/);
    const { data: ambiguous } = await save('Legacy EMI KPI', 'kpi', sum(emi));
    const assertBlocked = async (path, body, pattern = /Multiple relationship paths/) => {
      const result = await superAdmin('POST', `/api/widgets/${path}`, { body, status: 400 });
      assert.match(result.data.error, pattern);
      assert.equal(result.disposition, null);
    };
    await assertBlocked('preview', preview(sum(emi), runtime));
    await assertBlocked('preview/export', preview(sum(emi), runtime));
    await assertBlocked('query', saved(ambiguous.id, runtime));
    await assertBlocked('export', saved(ambiguous.id, runtime));
    assert.deepEqual((await superAdmin('POST', '/api/widgets/query', { body: saved(ambiguous.id, {}) })).data.data, [{ total: 165 }]);

    const { data: granted } = await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: pathDashboard.id, userId: account.id, permissions: { read: true, export: false } }
    });
    await admin('POST', '/api/widgets/export', { body: saved(ambiguous.id, {}), status: 403 });
    await superAdmin('POST', '/api/assignments', {
      body: { dashboardId: pathDashboard.id, userId: account.id, permissions: { read: true, export: true } }
    });
    const assertValue = async (title, queryConfig, filterRuntime, expected) => {
      const { data: widget } = await save(title, 'kpi', queryConfig);
      const draft = preview(queryConfig, filterRuntime);
      const { data: previewResult } = await superAdmin('POST', '/api/widgets/preview', { body: draft });
      const { data: queryResult } = await admin('POST', '/api/widgets/query', { body: saved(widget.id, filterRuntime) });
      const { data: batch } = await admin('POST', '/api/widgets/query-batch', {
        body: { ...scope, runtime: filterRuntime, widgets: [{ id: widget.id }, { id: ambiguous.id }] }
      });
      for (const result of [previewResult, queryResult, batch.results[widget.id]]) assert.deepEqual(result.data, [{ total: expected }]);
      if (filterRuntime.crossFilters) assert.match(batch.results[ambiguous.id].error, /Multiple relationship paths/);
      const csv = await admin('POST', '/api/widgets/export', { body: saved(widget.id, filterRuntime) });
      assert.equal(csv.data.split('\n').at(-1), `"${expected}"`);
      assert.equal((await superAdmin('POST', '/api/widgets/preview/export', { body: draft })).data, csv.data);
    };
    const [[oracle]] = await fixture.query(`SELECT
      (SELECT SUM(e.amount) FROM qa_path_emi e JOIN qa_path_orders o ON o.id = e.order_id WHERE o.label = 'A') AS directTotal,
      (SELECT SUM(e.amount) FROM qa_path_emi e JOIN qa_path_payments p ON p.id = e.payment_id JOIN qa_path_orders o ON o.id = p.order_id WHERE o.label = 'A') AS paymentTotal`);
    assert.deepEqual(oracle, { directTotal: '125.00', paymentTotal: '65.00' });
    await assertValue('Direct order', directQuery, runtime, Number(oracle.directTotal));
    await assertValue('Order via payment', paymentQuery, { ...runtime, slicers: [option(emi, 'state', 'ready')] }, Number(oracle.paymentTotal));
    const orderAndStatus = { slicers: [option(order, 'label', 'A'), option(emi, 'state', 'ready')] };
    await assertValue('Direct path with status', directQuery, orderAndStatus, 125);
    await assertValue('Direct path with reversed filter order', directQuery, { slicers: [...orderAndStatus.slicers].reverse() }, 125);
    await assertValue('Explicit saved join', { ...sum(emi), joins: [{ type: 'LEFT', fromColumn: 'order_id', relatedTable: order, toColumn: 'id' }] }, runtime, 125);

    const adjusting = option('qa_path_adjustments', 'state', 'applied');
    const card = option(payment, 'mode', 'card');
    for (const slicers of [[adjusting, card], [card, adjusting]]) {
      await assertBlocked('preview', preview(sum(emi), { slicers }));
      await assertBlocked('export', saved(ambiguous.id, { slicers }));
    }
    await assertValue('Explicit adjustment role', {
      ...sum(emi), filterPathBindings: [binding('qa_path_adjustments', 'state', 'reverse', [rel('qa_path_adjustments', 'emi_id', emi)])]
    }, { slicers: [adjusting, card] }, 100);

    const moved = { slicers: [option(transfer, 'state', 'moved')] };
    await assertBlocked('preview', preview(sum(order), moved));
    await assertBlocked('preview', preview({ baseTable: transfer, metrics: [{ key: 'total', table: transfer, field: 'id', function: 'COUNT' }] }, runtime));
    await assertValue('Reverse source role', { ...sum(order), filterPathBindings: [binding(transfer, 'state', 'reverse', [outgoing])] }, moved, 100);
    await assertValue('Reverse destination role', { ...sum(order), filterPathBindings: [binding(transfer, 'state', 'reverse', [incoming])] }, moved, 65);
    await assertValue('Same-line source role', { ...sum(order), sameLineFilterGroups: [{ relation: outgoing, fields: ['state', 'tier'] }] },
      { slicers: [...moved.slicers, option(transfer, 'tier', 'gold')] }, 100);
    await assertValue('Single path payment count', { baseTable: payment, metrics: [{ key: 'total', table: payment, field: 'id', function: 'COUNT' }] }, runtime, 1);

    const visitQuery = { baseTable: 'qa_path_visits', metrics: [{ key: 'total', table: 'qa_path_visits', field: 'id', function: 'COUNT' }],
      filterPathBindings: [binding('qa_path_locations', 'label', 'forward', [rel('qa_path_visits', 'location_id', 'qa_path_locations')])] };
    await assertBlocked('preview', preview(visitQuery, { slicers: [option('qa_path_locations', 'label', 'North')] }), /composite foreign key/);
    await superAdmin('DELETE', `/api/assignments/${granted.id}`);
    await admin('POST', '/api/widgets/query', { body: saved(ambiguous.id, {}), status: 403 });
  });

  await t.test('BI-07 keeps exact period values and rounds percentages once across preview, dashboard and CSV', async t => {
    const entries = `qa_comparison_${suffix}`;
    const entriesTable = mysql.escapeId(`sample_ecommerce_db.${entries}`);
    await db.query(`CREATE TABLE ${entriesTable} (
      id INT AUTO_INCREMENT PRIMARY KEY, scenario VARCHAR(32) NOT NULL, occurred_at DATETIME(6) NOT NULL,
      amount DECIMAL(26,4), currency_code CHAR(3), state VARCHAR(16), channel VARCHAR(16)
    )`);
    const cases = [
      { name: 'large', previous: '9007199254740992.0400', current: '11258999068426240.0500', deltaPercent: 25 },
      { name: 'fraction', previous: '9007199254740992.0100', current: '9007199254740992.0200', deltaPercent: 0 },
      { name: 'average', previous: '9007199254740992.04000000', current: '11258999068426240.05000000', deltaPercent: 25, fn: 'AVG' },
      { name: 'positive tie', previous: 100, current: 100.05, deltaPercent: 0.1 },
      { name: 'negative tie', previous: 100, current: 99.95, deltaPercent: -0.1 },
      { name: 'below tie', previous: 100000, current: 100049.9999, deltaPercent: 0 },
      { name: 'negative baseline', previous: -100, current: -75, deltaPercent: 25 },
      { name: 'zero baseline', previous: 0, current: 75, deltaPercent: null },
      { name: 'zero current', previous: 100, current: 0, deltaPercent: -100 },
      { name: 'missing prior row', previous: null, current: 75, deltaPercent: null },
      { name: 'null current value', previous: 100, current: null, deltaPercent: null },
      { name: 'large percent', previous: 0.0001, current: 10000000000000, deltaPercent: '9999999999999999900' }
    ];
    const priorStart = '2028-02-28';
    const currentStart = '2028-03-01';
    const currentEnd = '2028-03-02';
    const afterCurrent = '2028-03-03';
    const beforePrior = '2028-02-27 23:59:59.999999';
    const lastPrior = '2028-02-29 23:59:59.999999';
    const lastCurrent = '2028-03-02 23:59:59.999999';
    const insert = (scenario, timestamp, amount, currency = 'USD', state = 'POSTED', channel = 'online') =>
      db.execute(`INSERT INTO ${entriesTable} (scenario, occurred_at, amount, currency_code, state, channel) VALUES (?, ?, ?, ?, ?, ?)`,
        [scenario, timestamp, amount === null ? null : String(amount), currency, state, channel]);
    for (const entry of cases) {
      if (entry.previous !== null) await insert(entry.name, lastPrior, entry.previous);
      await insert(entry.name, lastCurrent, entry.current);
      await insert(entry.name, beforePrior, 1000);
      await insert(entry.name, afterCurrent, 2000);
      for (const timestamp of [lastCurrent, lastPrior]) {
        await insert(entry.name, timestamp, 3000, 'INR');
        await insert(entry.name, timestamp, 4000, 'USD', 'VOID');
        await insert(entry.name, timestamp, 5000, 'USD', 'POSTED', 'offline');
      }
    }
    await superAdmin('POST', `/api/data-sources/${source.id}/introspect`, { body: {} });
    const { data: comparisonDashboard } = await superAdmin('POST', '/api/dashboards', {
      status: 201, body: { name: 'BI-07 comparison fixture', dataSourceId: source.id }
    });
    t.after(() => superAdmin('DELETE', `/api/dashboards/${comparisonDashboard.id}`));
    const dashboardId = comparisonDashboard.id;
    const { data: comparisonPage } = await superAdmin('POST', '/api/pages', {
      status: 201, body: { dashboardId, name: 'Exact comparisons', slicers: [
        { id: 'dates', type: 'dateRange', table: entries, field: 'occurred_at', label: 'Date' },
        { id: 'state', type: 'dropdown', table: entries, field: 'state', label: 'State' }
      ] }
    });
    const pageId = comparisonPage.id;
    const save = (title, type, queryConfig) => superAdmin('POST', `/api/pages/${pageId}/widgets`, { body: { title, type, queryConfig }, status: 201 });
    const { data: channelChart } = await save('Channels', 'bar', {
      baseTable: entries, dimensions: [{ key: 'channel', table: entries, field: 'channel' }],
      metrics: [{ key: 'count', table: entries, field: 'id', function: 'COUNT' }]
    });
    await superAdmin('POST', '/api/assignments', { body: { dashboardId, userId: account.id, permissions: { read: true, export: true } } });
    const runtime = { includeComparison: true, slicers: [
      { table: entries, field: 'occurred_at', operator: 'between', value: currentStart, valueTo: currentEnd },
      { table: entries, field: 'state', operator: 'in', value: ['POSTED'] }
    ], crossFilters: [{ table: entries, field: 'channel', operator: 'equals', value: 'online', sourceWidgetId: channelChart.id }] };
    const normalize = value => value === null ? null : String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    for (const { name, previous, current, deltaPercent, fn = 'SUM' } of cases) {
      const [[oracle]] = await db.execute(`WITH totals AS (
        SELECT ${fn}(CASE WHEN occurred_at >= ? AND occurred_at < ? THEN amount END) AS previousValue,
               ${fn}(CASE WHEN occurred_at >= ? AND occurred_at < ? THEN amount END) AS currentValue
        FROM ${entriesTable} WHERE scenario = ? AND BINARY currency_code = 'USD' AND state = 'POSTED' AND channel = 'online'
      ) SELECT previousValue, currentValue,
        ROUND(CAST((currentValue - previousValue) * 100 AS DECIMAL(65,25)) / NULLIF(ABS(previousValue), 0), 1) AS deltaPercent
        FROM totals`, [priorStart, currentStart, currentStart, afterCurrent, name]);
      const expected = { previousValue: previous, currentValue: current, deltaPercent };
      for (const key of Object.keys(expected)) assert.equal(normalize(oracle[key]), normalize(expected[key]), `${name} ${key}`);
      const queryConfig = {
        baseTable: entries, currencyCode: 'USD', dateField: { table: entries, field: 'occurred_at' },
        metrics: [{ key: 'total', table: entries, field: 'amount', label: 'Amount', function: fn, format: 'currency' }],
        filters: [{ table: entries, field: 'scenario', operator: 'equals', value: name }]
      };
      const { data: widget } = await save(name, 'kpi', queryConfig);
      const draft = { dashboardId, queryConfig, runtime, presentation: { widgetType: 'kpi' } };
      const stored = { dashboardId, pageId, widgetId: widget.id, runtime };
      const { data: preview } = await superAdmin('POST', '/api/widgets/preview', { body: draft });
      const { data: saved } = await admin('POST', '/api/widgets/query', { body: stored });
      const { data: batch } = await admin('POST', '/api/widgets/query-batch', { body: {
        dashboardId, pageId, widgets: [{ id: widget.id, runtime: { includeComparison: true } }],
        runtime: { slicers: runtime.slicers, crossFilters: runtime.crossFilters }
      } });
      for (const result of [preview, saved, batch.results[widget.id]]) {
        assert.deepEqual(result.data, [{ total: current }], name);
        assert.deepEqual(result.comparison, expected, name);
      }
      if (name === 'large') {
        assert.equal(preview.filterContext.entries.find(entry => entry.source === 'widget').value, name);
        assert.equal(saved.filterContext.entries.find(entry => entry.source === 'widget').redacted, true);
        assert.equal(saved.filterContext.entries.find(entry => entry.source === 'widget').value, undefined);
        assert.equal(saved.filterContext.entries.find(entry => entry.source === 'system' && entry.stage === 'rows').value, 'USD');
        assert.equal(saved.filterContext.entries.find(entry => entry.stage === 'previousPeriod').value, priorStart);
      }
      const csv = await admin('POST', '/api/widgets/export', { body: stored });
      assert.equal(csv.data, `"Amount (USD)"\n"${current ?? ''}"`, name);
      assert.equal((await superAdmin('POST', '/api/widgets/preview/export', { body: draft })).data, csv.data);
      if (name === 'large') {
        const { data } = await admin('POST', '/api/widgets/query', { body: { ...stored, runtime: { ...runtime, slicers: [runtime.slicers[1]] } } });
        assert.equal(data.comparison, undefined);
      }
    }
  });

  await t.test('BI-08 sorts exact table values in MySQL before the row limit and uses that order for CSV', async t => {
    const tableName = `qa_table_sort_${suffix}`;
    const sortTable = mysql.escapeId(`sample_ecommerce_db.${tableName}`);
    await db.query(`CREATE TABLE ${sortTable} (
      id INT PRIMARY KEY, amount DECIMAL(24,2), recorded_at DATE NOT NULL,
      bucket VARCHAR(20) NOT NULL, state VARCHAR(16) NOT NULL
    )`);
    const amounts = ['500.00', '100.00', '9.00', '9007199254740992.01', '9007199254740992.02', '-9.00', null, '100.00', '0.00', '9999999999999999.99'];
    const buckets = ['500', '100', '9', 'Lower', 'Higher', 'Negative', 'Missing', 'Tie', 'Zero', 'Excluded'];
    for (const [index, amount] of amounts.entries()) {
      await db.execute(`INSERT INTO ${sortTable} VALUES (?, ?, ?, ?, ?)`, [
        index + 1, amount, `2028-03-${String(index === 8 ? 8 : index + 1).padStart(2, '0')}`, buckets[index], index === 9 ? 'OTHER' : 'ACTIVE'
      ]);
    }
    await superAdmin('POST', `/api/data-sources/${source.id}/introspect`, { body: {} });
    const { data: sortDashboard } = await superAdmin('POST', '/api/dashboards', {
      status: 201, body: { name: 'BI-08 table sort fixture', dataSourceId: source.id }
    });
    const dashboardId = sortDashboard.id;
    t.after(() => superAdmin('DELETE', `/api/dashboards/${dashboardId}`));
    const { data: page } = await superAdmin('POST', '/api/pages', { status: 201, body: {
      dashboardId, name: 'Exact table order', slicers: [{ id: 'state', type: 'dropdown', table: tableName, field: 'state', label: 'State' }]
    } });
    const pageId = page.id;
    const save = (title, queryConfig) => superAdmin('POST', `/api/pages/${pageId}/widgets`, {
      status: 201, body: { title, type: 'table', queryConfig }
    }).then(result => result.data);
    const { data: assignment } = await superAdmin('POST', '/api/assignments', {
      body: { dashboardId, userId: account.id, permissions: { read: true, export: true } }
    });
    const fields = Object.fromEntries(['id', 'amount', 'recorded_at', 'bucket'].map(field => [field, { key: field, table: tableName, field }]));
    const config = {
      baseTable: tableName, limit: 8, sortBy: `${tableName}.recorded_at`, sortOrder: 'DESC',
      dimensions: [fields.id, fields.amount, fields.bucket]
    };
    const detail = await save('Recent values', config);
    const slicers = [{ table: tableName, field: 'state', operator: 'in', value: ['ACTIVE'] }];

    const csvField = value => `"${value ?? ''}"`;
    async function assertOrder(widget, queryConfig, runtime, expected, exportRows) {
      const draft = { dashboardId, queryConfig, presentation: { widgetType: 'table' }, runtime };
      const stored = { dashboardId, pageId, widgetId: widget.id, runtime };
      const { slicers, crossFilters, ...sort } = runtime;
      const batch = { dashboardId, pageId, widgets: [{ id: widget.id, runtime: sort }], runtime: { slicers, crossFilters } };
      const previewBatch = {
        dashboardId, widgets: [{ id: widget.id, queryConfig, presentation: draft.presentation, runtime: sort }],
        runtime: { slicers, crossFilters }
      };
      const responses = await Promise.all([
        superAdmin('POST', '/api/widgets/preview', { body: draft }),
        superAdmin('POST', '/api/widgets/preview/batch', { body: previewBatch }),
        admin('POST', '/api/widgets/query', { body: stored }),
        admin('POST', '/api/widgets/query-batch', { body: batch }),
        superAdmin('POST', '/api/widgets/preview/export', { body: draft }),
        admin('POST', '/api/widgets/export', { body: stored })
      ]);
      assert.deepEqual(responses[0].data.data, expected);
      assert.deepEqual(responses[1].data.results[widget.id].data, expected);
      assert.deepEqual(responses[2].data.data, expected);
      assert.deepEqual(responses[3].data.results[widget.id].data, expected);
      const csv = rows => rows.map(row => Object.values(row).map(csvField).join(','));
      assert.deepEqual(responses[5].data.split('\n').slice(1), csv(exportRows));
      assert.equal(responses[4].data, responses[5].data);
    }

    const cases = [
      { orderSql: 'recorded_at DESC, id', ids: [8, 9, 7, 6, 5, 4, 3, 2, 1] },
      { sortBy: 'amount', sortOrder: 'DESC', orderSql: 'amount IS NULL, amount DESC, id', ids: [5, 4, 1, 2, 8, 3, 9, 6, 7] },
      { sortBy: 'amount', sortOrder: 'ASC', orderSql: 'amount IS NULL, amount ASC, id', ids: [6, 9, 3, 2, 8, 1, 4, 5, 7] },
      { sortBy: 'bucket', sortOrder: 'ASC', orderSql: 'bucket ASC, id', ids: [2, 1, 3, 5, 4, 7, 6, 8, 9] }
    ];
    for (const { sortBy, sortOrder, orderSql, ids } of cases) {
      const [oracle] = await db.query(`SELECT id, amount, bucket FROM ${sortTable} WHERE state='ACTIVE' ORDER BY ${orderSql}`);
      assert.deepEqual(oracle.map(row => row.id), ids);
      await assertOrder(detail, config, { slicers, sortBy, sortOrder }, oracle.slice(0, config.limit), oracle);
    }
    const desc = { sortBy: 'amount', sortOrder: 'DESC', slicers };
    const lowerPage = await admin('POST', '/api/widgets/query', { body: {
      dashboardId, pageId, widgetId: detail.id, runtime: { ...desc, limit: 4, page: 2 }
    } });
    assert.deepEqual(lowerPage.data.data.map(row => row.id), [8, 3, 9, 6]);
    const { data: generated } = await superAdmin('POST', '/api/widgets/preview/sql', { body: {
      dashboardId, queryConfig: config, presentation: { widgetType: 'table' }, runtime: desc
    } });
    assert.match(generated.sql, /ORDER BY .*amount.*IS NULL ASC, .*amount.*DESC, .*id.*ASC\nLIMIT/);

    const byDate = { ...config, dimensions: [fields.id, { ...fields.recorded_at, timeGrain: 'day' }] };
    const dateWidget = await save('Sort calendar days', byDate);
    const [dateOracle] = await db.query(`SELECT id, DATE_FORMAT(recorded_at, '%Y-%m-%d') AS recorded_at FROM ${sortTable} WHERE state='ACTIVE' ORDER BY recorded_at ASC, id`);
    await assertOrder(dateWidget, byDate, { slicers, sortBy: 'recorded_at', sortOrder: 'ASC' }, dateOracle.slice(0, byDate.limit), dateOracle);

    const grouped = { baseTable: tableName, dimensions: [fields.bucket], metrics: [{ ...fields.amount, function: 'SUM' }], limit: 5 };
    const aggregate = await save('Grouped amounts', grouped);
    const [groupOracle] = await db.query(`SELECT bucket, SUM(amount) AS amount FROM ${sortTable}
      WHERE state='ACTIVE' GROUP BY bucket ORDER BY SUM(amount) IS NULL, SUM(amount) DESC, bucket`);
    assert.deepEqual(groupOracle.map(row => row.bucket), ['Higher', 'Lower', '500', '100', 'Tie', '9', 'Zero', 'Negative', 'Missing']);
    const groups = groupOracle.map(({ bucket, amount }) => ({
      bucket, amount: amount === null || Number(amount) > Number.MAX_SAFE_INTEGER ? amount : Number(amount)
    }));
    await assertOrder(aggregate, grouped, desc, groups.slice(0, grouped.limit), groups);

    const decimals = amounts.slice(0, 9).map((amount, index) => `WHEN ${index + 1} THEN ${amount ?? 'NULL'}`).join(' ');
    const customSql = `SELECT id, CAST(CASE id ${decimals} END AS DECIMAL(24,2)) AS amount
      FROM dm_events WHERE id <= 9 ORDER BY id DESC LIMIT 8`;
    const authored = { baseTable: 'custom_sql', customSql, limit: 5 };
    const sqlWidget = await save('SQL limited amounts', authored);
    const [authoredOracle] = await db.query(`SELECT * FROM (${customSql.replace('FROM dm_events', 'FROM sample_ecommerce_db.dm_events')}) AS limited
      ORDER BY amount IS NULL, amount DESC, id`);
    assert.deepEqual(authoredOracle.map(row => row.id), [5, 4, 2, 8, 3, 9, 6, 7]);
    await assertOrder(sqlWidget, authored, { sortBy: 'amount', sortOrder: 'DESC' }, authoredOracle.slice(0, authored.limit), authoredOracle);

    for (const [widget, queryConfig, invalidColumn] of [[detail, config, 'state'], [sqlWidget, authored, 'label']]) {
      const runtime = { sortBy: invalidColumn, sortOrder: 'DESC' };
      const draft = { dashboardId, queryConfig, presentation: { widgetType: 'table' }, runtime };
      const stored = { dashboardId, pageId, widgetId: widget.id, runtime };
      for (const path of ['preview', 'preview/export']) {
        assert.match((await superAdmin('POST', `/api/widgets/${path}`, { body: draft, status: 400 })).data.error, /sort by a column/i);
      }
      for (const path of ['query', 'export']) {
        assert.match((await admin('POST', `/api/widgets/${path}`, { body: stored, status: 400 })).data.error, /sort by a column/i);
      }
    }
    await superAdmin('DELETE', `/api/assignments/${assignment.id}`);
    const stored = { dashboardId, pageId, widgetId: detail.id, runtime: desc };
    await admin('POST', '/api/widgets/query', { body: stored, status: 403 });
    await admin('POST', '/api/widgets/export', { body: stored, status: 403 });
    await superAdmin('POST', '/api/assignments', { body: { dashboardId, userId: account.id, permissions: { read: true, export: false } } });
    await admin('POST', '/api/widgets/query', { body: stored });
    await admin('POST', '/api/widgets/export', { body: stored, status: 403 });
  });

  await t.test('structured, SQL, table, and widget CSVs contain all matching rows', async () => {
    await shareReport(report.id, true);
    const standalone = await admin('GET', `/api/reports/${report.id}/export?search=Shipment+50025`);
    assert.match(standalone.data, /"Shipment 50025"$/);
    assert.deepEqual((await admin('GET', '/api/dashboards')).data, []);
    const { data: custom } = await saveReport('Shipment SQL', {
      customSql: 'SELECT id, label FROM dm_events'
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
