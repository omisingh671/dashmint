import { escapeId } from 'mysql2';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { MeasureReviewRequired, type MeasureDefinition } from './semanticMeasures.js';
import { hasPhysicalKey } from './physicalKeys.js';

export interface SnapshotContext {
  asOfDate: string;
  policy: 'carryForward' | 'sameDay';
  fromDate?: string;
}

const dayMs = 86_400_000;
const calendarSql = "JSON_TABLE(?, '$[*]' COLUMNS (as_of VARCHAR(10) PATH '$'))";

interface SnapshotField {
  name: string;
  isVisible: boolean;
  isNullable: boolean;
  displayFormat: string;
}

export async function planRollingSnapshot(
  definition: MeasureDefinition, fields: SnapshotField[], getPool: () => Promise<Pool>, requestedDate?: string,
  daily?: { from?: string }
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
  if (!await hasPhysicalKey(await getPool(), definition.table, [snapshot.tieBreaker], required)) {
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
  const context: SnapshotContext = { asOfDate: asOf.data, policy: snapshot.policy };
  if (daily) {
    const defaultStart = new Date(Math.max(Date.parse('1000-01-01'), Date.parse(asOf.data) - 29 * dayMs)).toISOString().slice(0, 10);
    const start = z.string().date().safeParse(daily.from ?? defaultStart);
    if (!start.success || start.data < '1000-01-01' || start.data > asOf.data) {
      throw new MeasureReviewRequired('Choose valid start and end dates for the inventory trend.');
    }
    const beginning = Date.parse(start.data);
    const days = (Date.parse(asOf.data) - beginning) / dayMs + 1;
    if (days > 90) throw new MeasureReviewRequired('Choose at most 90 days for a daily inventory trend.');
    context.fromDate = start.data;
    const calendar = JSON.stringify(Array.from({ length: days }, (_, index) => new Date(beginning + index * dayMs).toISOString().slice(0, 10)));
    const projection = visible.map(field => field.name === dateField
      ? `d.as_of AS ${date}` : `s.${id(field.name)}`).join(', ');
    const entities = snapshot.entityKeys.map(key => `s.${id(key)}`).join(', ');
    return {
      from: `FROM (SELECT ${columns} FROM (
        SELECT ${projection}, ROW_NUMBER() OVER (
          PARTITION BY d.as_of, ${entities} ORDER BY s.${date} DESC, s.${id(snapshot.tieBreaker)} DESC
        ) AS ${id(rank)} FROM ${calendarSql} AS d
        JOIN ${id(definition.table)} AS s ON s.${date} < DATE_ADD(d.as_of, INTERVAL 1 DAY)
        ${sameDay ? `AND s.${date} >= d.as_of` : ''}
      ) AS __dm_inventory WHERE ${id(rank)} = 1) AS ${id(definition.table)}`,
      values: [calendar], context, daily: { calendar, days }
    };
  }
  return {
    from: `FROM (SELECT ${columns} FROM (SELECT ${columns}, ROW_NUMBER() OVER (
      PARTITION BY ${partition} ORDER BY ${date} DESC, ${id(snapshot.tieBreaker)} DESC
    ) AS ${id(rank)} FROM ${id(definition.table)}
    WHERE ${date} < DATE_ADD(?, INTERVAL 1 DAY)${sameDay ? ` AND ${date} >= ?` : ''}
    ) AS __dm_inventory WHERE ${id(rank)} = 1) AS ${id(definition.table)}`,
    values: sameDay ? [asOf.data, asOf.data] : [asOf.data],
    context
  };
}

export function completeSnapshotCalendar(sql: string, dateAlias: string, valueAlias: string, sortKey: string, direction: 'ASC' | 'DESC') {
  const date = escapeId(dateAlias, true);
  const value = escapeId(valueAlias, true);
  const order = sortKey === valueAlias ? `totals.${value} IS NULL ASC, totals.${value} ${direction}, d.as_of ASC` :
    `d.as_of ${direction}`;
  return `SELECT d.as_of AS ${date}, totals.${value} FROM ${calendarSql} AS d
    LEFT JOIN (${sql}) AS totals ON d.as_of = totals.${date} ORDER BY ${order}`;
}

export function snapshotQuantity(expression: string) {
  return `CASE WHEN COUNT(*) = COUNT(${expression}) THEN SUM(${expression}) END`;
}
