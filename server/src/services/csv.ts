import { once } from 'node:events';
import type { Response } from 'express';
import type { PoolConnection } from 'mysql2';
import { dbPoolManager } from './query.js';

export interface CsvQuery {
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

function csvCell(value: unknown) {
  const text = value instanceof Date ? value.toISOString() : String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

export async function sendCsv(
  res: Response,
  query: CsvQuery | CsvRows,
  filename: string,
  onComplete: (rowCount: number) => Promise<void>
) {
  const header = query.columns.map(column => csvCell(column.displayName)).join(',');
  const formatRow = (row: Record<string, unknown>) => query.columns.map(column => csvCell(row[column.name])).join(',');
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

  const controller = new AbortController();
  const rows = connection.query({ sql: query.sql, values: query.values, timeout: query.timeout }).stream();
  const onClose = () => {
    controller.abort();
    rows.destroy();
  };
  res.once('close', onClose);

  const writeHeader = () => {
    res.attachment(filename).type('text/csv');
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
      connection.release();
    } else {
      // An interrupted MySQL query must not return its connection to the pool.
      connection.destroy();
    }
  }
}
