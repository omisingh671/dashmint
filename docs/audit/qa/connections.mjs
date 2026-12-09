import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import test from 'node:test';
import mysql from 'mysql2/promise';

const origin = new URL(process.env.DASHMINT_AUDIT_API);
const port = Number(process.env.DASHMINT_AUDIT_MYSQL_PORT);
assert.equal(origin.hostname, '127.0.0.1');
assert.ok(Number.isInteger(port) && port > 3306);

test('connection wizard verifies and saves an entire source once', async t => {
  const db = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root' });
  const suffix = randomUUID().slice(0, 8);
  const database = 'dashmint_connect_' + suffix;
  const emptyDatabase = database + '_empty';
  const dbName = mysql.escapeId(database);
  const emptyName = mysql.escapeId(emptyDatabase);
  const fixture = {
    host: '127.0.0.1', port, database, username: 'dashmint_reader',
    password: 'DashmintFixtureRead28', name: 'Connection fixture ' + suffix
  };
  const sockets = new Set();
  const stall = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
  });
  const createdDatabases = [];
  let dashboardId;

  let cookie;
  async function request(method, path, body, signal = AbortSignal.timeout(30000)) {
    const response = await fetch(new URL('/api' + path, origin), {
      method, signal,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    cookie ||= response.headers.getSetCookie()[0]?.split(';')[0];
    return { status: response.status, data: await response.json() };
  }
  const connect = (changes = {}, signal) => request('POST', '/data-sources/connect', { ...fixture, ...changes }, signal);
  const sources = async () => {
    const result = await request('GET', '/data-sources');
    assert.equal(result.status, 200);
    return result.data.filter(source => [database, emptyDatabase].includes(source.database));
  };

  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    if (stall.listening) await new Promise(resolve => stall.close(resolve));
    try {
      if (cookie) {
        if (dashboardId) assert.equal((await request('DELETE', '/dashboards/' + dashboardId)).status, 200);
        for (const source of await sources()) {
          assert.equal((await request('DELETE', '/data-sources/' + source.id)).status, 200);
        }
      }
      for (const { name, accessGranted } of createdDatabases) {
        if (accessGranted) {
          await db.query(`REVOKE SELECT, SHOW VIEW ON ${name}.* FROM 'dashmint_reader'@'127.0.0.1'`);
        }
        await db.query(`DROP DATABASE ${name}`);
      }
    } finally {
      await db.end();
    }
  });
  assert.equal((await request('POST', '/auth/login', { email: 'super@dashmint.com', password: 'adminpassword' })).status, 200);
  for (const name of [dbName, emptyName]) {
    await db.query(`CREATE DATABASE ${name}`);
    const cleanup = { name, accessGranted: false };
    createdDatabases.push(cleanup);
    await db.query(`GRANT SELECT, SHOW VIEW ON ${name}.* TO 'dashmint_reader'@'127.0.0.1'`);
    cleanup.accessGranted = true;
  }
  await db.query(`CREATE TABLE ${dbName}.accounts (id INT PRIMARY KEY, name VARCHAR(24))`);
  await db.query(`CREATE TABLE ${dbName}.orders (id INT PRIMARY KEY, account_id INT, amount DECIMAL(8,2), FOREIGN KEY (account_id) REFERENCES accounts(id))`);
  await db.query(`INSERT INTO ${dbName}.accounts VALUES (1, 'Retail')`);
  await db.query(`INSERT INTO ${dbName}.orders VALUES (10, 1, 120.45), (11, 1, 79.55)`);
  stall.listen(0, '127.0.0.1');
  await once(stall, 'listening');
  const silentPort = stall.address().port;

  await t.test('wrong credentials leave nothing saved', async () => {
    const result = await connect({ password: 'incorrect-fixture-password' });
    assert.equal(result.status, 400);
    assert.match(result.data.error, /username, password and database permissions/);
    assert.deepEqual(await sources(), []);
  });

  await t.test('an empty schema is actionable and leaves nothing saved', async () => {
    const result = await connect({ database: emptyDatabase });
    assert.equal(result.status, 422);
    assert.match(result.data.error, /no accessible base tables/);
    assert.deepEqual(await sources(), []);
  });

  await t.test('a stalled MySQL handshake times out with no saved source', async () => {
    const result = await connect({ port: silentPort });
    assert.equal(result.status, 504);
    assert.match(result.data.error, /timed out/);
    assert.deepEqual(await sources(), []);
  });

  await t.test('cancelling an in-flight scan leaves no draft', async () => {
    const controller = new AbortController();
    const accepted = once(stall, 'connection', { signal: AbortSignal.timeout(5000) });
    const requestPromise = assert.rejects(connect({ port: silentPort }, controller.signal), { name: 'AbortError' });
    const [socket] = await accepted;
    controller.abort();
    await requestPromise;
    socket.destroy();
    assert.deepEqual(await sources(), []);
  });

  await t.test('corrected credentials and concurrent submits publish one complete source', async () => {
    const responses = await Promise.all([connect(), connect()]);
    assert.deepEqual(responses.map(result => result.status).sort(), [201, 409], JSON.stringify(responses));
    const created = responses.find(result => result.status === 201).data;
    const duplicate = responses.find(result => result.status === 409).data;
    assert.equal(duplicate.code, 'SOURCE_EXISTS');
    assert.equal(duplicate.source.id, created.source.id);
    assert.equal(duplicate.source.ready, true);
    assert.equal(created.scan.tableCount, 2);
    assert.equal(created.scan.declaredCount, 1);
    assert.equal('password' in created.source, false);
    const [{ id, lastSyncedAt }] = await sources();
    assert.equal(id, created.source.id);
    assert.ok(lastSyncedAt);
    assert.equal((await sources()).length, 1);

    const { data: source } = await request('GET', '/data-sources/' + id);
    assert.deepEqual(source.models.map(model => model.name), ['accounts', 'orders']);
    assert.ok(source.relations.some(relation => relation.fromColumn === 'account_id' && relation.toTable === 'accounts'));
    assert.equal((await connect({ name: 'A second name' })).data.source.id, id);

    const { data: dashboard, status } = await request('POST', '/dashboards', { name: 'Order reconciliation', dataSourceId: id });
    assert.equal(status, 201);
    dashboardId = dashboard.id;
    const page = await request('POST', '/pages', { dashboardId, name: 'Sales' });
    assert.equal(page.status, 201);
    const widgetPath = `/pages/${page.data.id}/widgets`;
    const definition = {
      title: 'Order total', type: 'kpi',
      queryConfig: { baseTable: 'orders', metrics: [{ table: 'orders', field: 'amount', key: 'total', function: 'SUM' }] }
    };
    const unscoped = await request('POST', widgetPath, definition);
    assert.equal(unscoped.status, 400);
    assert.match(unscoped.data.error, /confirm a single currency/i);
    const widget = await request('POST', widgetPath, {
      ...definition, queryConfig: { ...definition.queryConfig, currencyCode: 'INR' }
    });
    assert.equal(widget.status, 201);
    const query = await request('POST', '/widgets/query', { dashboardId, pageId: page.data.id, widgetId: widget.data.id });
    assert.deepEqual(query.data.data, [{ total: 200 }]);
    assert.equal(query.data.columns[0].currencyCode, 'INR');
  });

  await t.test('a previously incomplete source is surfaced for repair', async () => {
    const prior = await request('POST', '/data-sources', { ...fixture, database: emptyDatabase });
    assert.equal(prior.status, 201);
    const result = await connect({ database: emptyDatabase });
    assert.equal(result.status, 409);
    assert.equal(result.data.source.id, prior.data.id);
    assert.equal(result.data.source.ready, false);
  });
});
