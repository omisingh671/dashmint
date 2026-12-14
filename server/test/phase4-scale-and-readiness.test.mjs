import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import prisma from '../dist/lib/prisma.js';
import { isQueryTimeoutError, QueryCancelledError } from '../dist/lib/customerMysql.js';
import { executeWidgetQuery } from '../dist/services/biQuery.js';
import { csvCell, sendCsv } from '../dist/services/csv.js';
import { dbPoolManager } from '../dist/services/query.js';
import { AuthorizedQueryCache } from '../dist/services/queryCache.js';

test('AuthorizedQueryCache isolates principal, policy, freshness, and revisions, bounds size, and deduplicates concurrency', async () => {
  const cache = new AuthorizedQueryCache(3, 10_000);

  const base = {
    userId: 'user-1',
    globalRole: 'ADMIN',
    permissionsKey: '{"read":true,"export":false}',
    inspectPrivateFilters: false,
    dashboardId: 'dash-1',
    dataSourceId: 'ds-1',
    lastSyncedAt: '2026-12-14T00:00:00.000Z',
    pageId: 'page-1',
    widgetId: 'w-1',
    measureRevisionId: 'rev-1',
    sqlTemplateRevisionId: null,
    queryConfig: { baseTable: 'orders' },
    runtime: { slicers: [] }
  };

  const kUser1 = cache.buildKey(base);
  const kUser2 = cache.buildKey({ ...base, userId: 'user-2' });
  const kDifferentPerms = cache.buildKey({ ...base, permissionsKey: '{"read":true,"export":true}' });
  const kStaleSync = cache.buildKey({ ...base, lastSyncedAt: '2026-12-14T01:00:00.000Z' });
  const kNewMeasureRev = cache.buildKey({ ...base, measureRevisionId: 'rev-2' });

  assert.equal(new Set([kUser1, kUser2, kDifferentPerms, kStaleSync, kNewMeasureRev]).size, 5);

  // Singleflight concurrent deduplication: 8 parallel callers invoke loader only once
  let loaderCalls = 0;
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      cache.getOrLoad(kUser1, { dashboardId: 'dash-1', dataSourceId: 'ds-1' }, async () => {
        loaderCalls++;
        await new Promise(r => setTimeout(r, 15));
        return { rows: [42] };
      })
    )
  );
  assert.equal(loaderCalls, 1);
  assert.equal(results.every(r => r.rows[0] === 42), true);

  // LRU eviction bound (maxEntries = 3)
  cache.set('k2', { v: 2 }, { dashboardId: 'dash-1', dataSourceId: 'ds-1' });
  cache.set('k3', { v: 3 }, { dashboardId: 'dash-2', dataSourceId: 'ds-2' });
  cache.set('k4', { v: 4 }, { dashboardId: 'dash-2', dataSourceId: 'ds-2' });
  assert.equal(cache.getStats().activeEntries, 3);
  assert.equal(cache.get(kUser1), undefined);

  // Aborted execution must not poison cache
  const ac = new AbortController();
  ac.abort();
  await cache.getOrLoad(
    'k-abort',
    { dashboardId: 'dash-1', dataSourceId: 'ds-1' },
    async () => ({ rows: ['should-not-cache'] }),
    { signal: ac.signal }
  );
  assert.equal(cache.get('k-abort'), undefined);

  // Dashboard & DataSource invalidation
  cache.invalidateDashboard('dash-1');
  assert.equal(cache.get('k2'), undefined);
  assert.deepEqual(cache.get('k3'), { v: 3 });
  cache.invalidateDataSource('ds-2');
  assert.equal(cache.getStats().activeEntries, 0);
});

test('ConnectionPoolManager deduplicates concurrent cold pool creation and AbortSignal cancels pre-flight queries', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  let dataSourceId;
  let dashboardId;

  t.after(async () => {
    try {
      if (dataSourceId) await dbPoolManager.closePool(dataSourceId).catch(() => {});
      if (dashboardId) await prisma.dashboard.delete({ where: { id: dashboardId } }).catch(() => {});
      if (dataSourceId) await prisma.dataSource.delete({ where: { id: dataSourceId } }).catch(() => {});
    } finally {
      await prisma.$disconnect();
    }
  });

  const ds = await prisma.dataSource.create({
    data: {
      name: `Phase4 Pool Test ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `phase4_${suffix}`,
      models: {
        create: {
          name: 'orders',
          displayName: 'Orders',
          isVisible: true,
          fields: {
            create: [
              { name: 'id', displayName: 'ID', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' }
            ]
          }
        }
      }
    }
  });
  dataSourceId = ds.id;
  const dash = await prisma.dashboard.create({ data: { name: `Phase4 Dash ${suffix}`, dataSourceId } });
  dashboardId = dash.id;

  const beforeCount = dbPoolManager.getStats().activePoolCount;
  const pools = await Promise.all(
    Array.from({ length: 6 }, () => dbPoolManager.getPool(dataSourceId))
  );
  assert.equal(new Set(pools).size, 1, '6 concurrent cold getPool calls must share one pool');
  assert.equal(dbPoolManager.getStats().activePoolCount, beforeCount + 1);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    executeWidgetQuery(
      dashboardId,
      { baseTable: 'orders', metrics: [{ key: 'c', table: 'orders', field: 'id', function: 'COUNT' }] },
      { signal: ac.signal }
    ),
    (err) => err instanceof QueryCancelledError
  );

  assert.equal(isQueryTimeoutError(Object.assign(new Error('timeout'), { code: 'ER_QUERY_TIMEOUT', errno: 3024 })), true);
  assert.equal(isQueryTimeoutError(new Error('Query execution was interrupted, maximum statement execution time exceeded')), true);
  assert.equal(isQueryTimeoutError(new Error('Syntax error near SELECT')), false);
});

test('Spreadsheet CSV neutralizes formula injection payloads and streams 100K rows safely', async () => {
  assert.equal(csvCell('=CMD|"/C calc"!A0', true), `"'=CMD|""/C calc""!A0"`);
  assert.equal(csvCell('+1+2', true), `"'+1+2"`);
  assert.equal(csvCell('-@SUM(A1:A2)', true), `"'-@SUM(A1:A2)"`);
  assert.equal(csvCell('@evil', true), `"'@evil"`);
  assert.equal(csvCell('\u200B=1', true), `"'\u200B=1"`);
  assert.equal(csvCell('＝SUM(1)', true), `"'＝SUM(1)"`);
  assert.equal(csvCell('-42.50', true), `"-42.50"`);
  assert.equal(csvCell(null, true), `"\\N"`);
  assert.equal(csvCell('\\leading', true), `"\\\\leading"`);

  // Verify streaming backpressure & chunk completeness with a 100K-row MySQL mock stream
  const rowCountTotal = 100_000;
  let released = false;
  const stream = new PassThrough({ objectMode: true });
  let pushed = 0;
  const pushBatch = () => {
    while (pushed < rowCountTotal) {
      const ok = stream.write({ id: pushed + 1, name: `Row ${pushed + 1}` });
      pushed++;
      if (!ok) {
        stream.once('drain', pushBatch);
        return;
      }
    }
    stream.end();
  };

  const mockConn = {
    promise: () => ({ query: async () => [[]] }),
    query: () => {
      queueMicrotask(pushBatch);
      return { stream: () => stream };
    },
    execute: () => ({ stream: () => stream }),
    release: () => { released = true; },
    destroy: () => { released = false; }
  };

  class MockRes extends EventEmitter {
    req = { query: { csvFormat: 'spreadsheet' } };
    headersSent = false;
    destroyed = false;
    lineCount = 0;
    attachment() { return this; }
    type() { this.headersSent = true; return this; }
    set() { return this; }
    write(chunk) {
      for (let i = 0; i < chunk.length; i++) {
        if (chunk.charCodeAt(i) === 10) this.lineCount++;
      }
      return true;
    }
    end() { this.emit('finish'); }
    destroy() { this.destroyed = true; }
  }

  const res = new MockRes();
  let loggedRows = 0;
  await sendCsv(
    res,
    {
      dataSourceId: 'ds-mock',
      acquireConnection: async () => mockConn,
      sql: 'SELECT id, name FROM mock',
      values: [],
      columns: [
        { name: 'id', displayName: 'ID' },
        { name: 'name', displayName: 'Name' }
      ]
    },
    'scale_test.csv',
    async (count) => { loggedRows = count; }
  );

  assert.equal(loggedRows, rowCountTotal);
  assert.equal(res.lineCount, rowCountTotal); // header + 100K newline-prefixed rows
  assert.equal(released, true);
});
