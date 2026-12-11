import { escapeId } from 'mysql2';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { MeasureReviewRequired, type MeasureDefinition } from './semanticMeasures.js';

interface SnapshotField {
  name: string;
  isVisible: boolean;
  isNullable: boolean;
  displayFormat: string;
}

export async function planRollingSnapshot(
  definition: MeasureDefinition, fields: SnapshotField[], getPool: () => Promise<Pool>, requestedDate?: string
) {
  const { rollingSnapshot: snapshot, dateField } = definition;
  if (!snapshot || !dateField) return undefined;
  const asOf = z.string().date().safeParse(requestedDate ?? snapshot.asOfDate);
  if (!asOf.success || asOf.data < '1000-01-01' || asOf.data >= '9999-12-31') {
    throw new MeasureReviewRequired('Choose a valid as-of date for the inventory snapshot.');
  }
  const visible = fields.filter(field => field.isVisible);
  const order = visible.find(field => field.name === snapshot.tieBreaker);
  if (!order || order.isNullable || snapshot.entityKeys.some(key => !visible.some(field => field.name === key && !field.isNullable)) ||
      snapshot.entityKeys.some(key => key === dateField || key === snapshot.tieBreaker) ||
      visible.find(field => field.name === definition.field)?.displayFormat === 'currency') {
    throw new MeasureReviewRequired('Inventory snapshots require non-NULL entity keys, a single unique non-NULL tie-break field, and a quantity field.');
  }
  const required = [...snapshot.entityKeys, snapshot.tieBreaker];
  const pool = await getPool();
  const [[keys], [indexes]] = await Promise.all([
    pool.query<RowDataPacket[]>(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND IS_NULLABLE = 'NO' AND COLUMN_NAME IN (?)",
      [definition.table, required]
    ),
    pool.query<RowDataPacket[]>(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND NON_UNIQUE = 0
       GROUP BY INDEX_NAME HAVING COUNT(*) = 1 AND MAX(COLUMN_NAME) = ?`,
      [definition.table, snapshot.tieBreaker]
    )
  ]);
  if (keys.length !== required.length || !indexes.length) {
    throw new MeasureReviewRequired('The live source must enforce a unique tie-break key and non-NULL inventory keys.');
  }

  // Project catalog fields explicitly so the helper rank cannot collide with a customer column.
  let rank = '__dm_inventory_rank';
  while (fields.some(field => field.name.toLowerCase() === rank)) rank += '_';
  const id = (name: string) => escapeId(name, true);
  const date = id(dateField);
  const columns = visible.map(field => id(field.name)).join(', ');
  const partition = snapshot.entityKeys.map(id).join(', ');
  const sameDay = snapshot.policy === 'sameDay';
  return {
    from: `FROM (SELECT ${columns} FROM (SELECT ${columns}, ROW_NUMBER() OVER (
      PARTITION BY ${partition} ORDER BY ${date} DESC, ${id(snapshot.tieBreaker)} DESC
    ) AS ${id(rank)} FROM ${id(definition.table)}
    WHERE ${date} < DATE_ADD(?, INTERVAL 1 DAY)${sameDay ? ` AND ${date} >= ?` : ''}
    ) AS __dm_inventory WHERE ${id(rank)} = 1) AS ${id(definition.table)}`,
    values: sameDay ? [asOf.data, asOf.data] : [asOf.data],
    context: { asOfDate: asOf.data, policy: snapshot.policy }
  };
}

export function snapshotQuantity(expression: string) {
  return `CASE WHEN COUNT(*) = COUNT(${expression}) THEN SUM(${expression}) END`;
}
