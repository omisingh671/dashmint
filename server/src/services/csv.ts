import { once } from 'node:events';
import type { Response } from 'express';
import type { PoolConnection } from 'mysql2';
import { dbPoolManager } from './query.js';

export interface CsvQuery {
  dataSourceId: string;
  sql: string;
  values: unknown[];
  timeout?: number;
  columns: Array<{ name: string; displayName: string }>;
  mapRow?: (row: Record<string, unknown>) => Record<string, unknown>;
}

function csvCell(value: unknown) {
  const text = value instanceof Date ? value.toISOString() : String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

export async function sendCsv(
  res: Response,
  query: CsvQuery,
  filename: string,
  onComplete: (rowCount: number) => Promise<void>
) {
  const pool = await dbPoolManager.getRawPool(query.dataSourceId);
  const connection = await new Promise<PoolConnection>((resolve, reject) => {
    pool.getConnection((error, acquired) => error ? reject(error) : resolve(acquired));
  });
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
    return res.write(query.columns.map(column => csvCell(column.displayName)).join(','));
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
      const line = query.columns.map(column => csvCell(row[column.name])).join(',');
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
