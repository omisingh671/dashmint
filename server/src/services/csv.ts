import { once } from 'node:events';
import type { Response } from 'express';
import type { PoolConnection } from 'mysql2';
import { dbPoolManager } from './query.js';
import type { SnapshotContext } from './rollingSnapshot.js';
import { EXPORT_TIMEOUT_MS, READ_TIMEOUT_MS } from '../lib/customerMysql.js';

export interface CsvQuery {
  prepared?: boolean;
  snapshot?: SnapshotContext;
  dataSourceId: string;
  acquireConnection?: () => Promise<PoolConnection>;
  sql: string;
  values: unknown[];
  timeout?: number;
  columns: Array<{ name: string; displayName: string }>;
  mapRow?: (row: Record<string, unknown>) => Record<string, unknown>;
}

export interface CsvRows {
  columns: CsvQuery['columns'];
  rows: ReadonlyArray<Record<string, unknown>>;
}

export function csvCell(value: unknown, spreadsheet: boolean) {
  let text = value instanceof Date ? value.toISOString() : String(value ?? '');
  if (spreadsheet) {
    if (value === null || value === undefined) text = '\\N';
    else if (text.startsWith('\\')) text = `\\${text}`;
    else if (/^[\s\p{Cf}]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text) && !/^-?\d+(?:\.\d+)?$/.test(text)) text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

export async function sendCsv(
  res: Response,
  query: CsvQuery | CsvRows,
  filename: string,
  onComplete: (rowCount: number) => Promise<void>
) {
  const spreadsheet = res.req.query.csvFormat === 'spreadsheet';
  const header = query.columns.map(column => csvCell(column.displayName, spreadsheet)).join(',');
  const formatRow = (row: Record<string, unknown>) => query.columns.map(column => csvCell(row[column.name], spreadsheet)).join(',');
  if ('rows' in query) {
    if (res.destroyed) return;
    await onComplete(query.rows.length);
    if (res.destroyed) return;
    res.attachment(filename).type('text/csv').end([header, ...query.rows.map(formatRow)].join('\n'));
    return;
  }

  const connection = await (query.acquireConnection?.() ?? dbPoolManager.getRawPool(query.dataSourceId).then(pool =>
    new Promise<PoolConnection>((resolve, reject) => {
      pool.getConnection((error, acquired) => error ? reject(error) : resolve(acquired));
    })
  ));
  if (res.destroyed) {
    connection.release();
    return;
  }

  const timeout = query.timeout ?? EXPORT_TIMEOUT_MS;
  try {
    await connection.promise().query('SET SESSION max_execution_time = ?', [timeout]);
  } catch (error) {
    connection.destroy();
    throw error;
  }
  if (res.destroyed) {
    connection.destroy();
    return;
  }
  const controller = new AbortController();
  const command = { sql: query.sql, values: query.values, timeout };
  const rows = (query.prepared ? connection.execute(command) : connection.query(command)).stream();
  const onClose = () => {
    controller.abort();
    rows.destroy();
  };
  res.once('close', onClose);

  const writeHeader = () => {
    res.attachment(filename).type('text/csv');
    if (query.snapshot) res.set('X-DashMint-As-Of', query.snapshot.asOfDate).set('X-DashMint-Snapshot-Policy', query.snapshot.policy);
    if (query.snapshot?.fromDate) res.set('X-DashMint-From-Date', query.snapshot.fromDate);
    return res.write(header);
  };

  let rowCount = 0;
  let queryFinished = false;
  try {
    for await (const raw of rows) {
      if (controller.signal.aborted) return;

      if (rowCount === 0 && !writeHeader()) {
        await once(res, 'drain', { signal: controller.signal });
      }
      const row = query.mapRow ? query.mapRow(raw) : raw;
      const line = formatRow(row);
      if (!res.write(`\n${line}`)) {
        await once(res, 'drain', { signal: controller.signal });
      }
      rowCount++;
    }
    if (controller.signal.aborted) return;
    queryFinished = true;
    if (rowCount === 0) writeHeader();
    await onComplete(rowCount);
    res.end();
  } catch (error) {
    if (controller.signal.aborted) return;
    if (!res.headersSent) throw error;
    res.destroy(error instanceof Error ? error : undefined);
  } finally {
    res.off('close', onClose);
    if (queryFinished) {
      try {
        await connection.promise().query('SET SESSION max_execution_time = ?', [READ_TIMEOUT_MS]);
        connection.release();
      } catch {
        connection.destroy();
      }
    } else {
      // An interrupted MySQL query must not return its connection to the pool.
      connection.destroy();
    }
  }
}
