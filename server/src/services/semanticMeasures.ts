import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { currencyCode } from './currencyScope.js';
import { escapeId } from 'mysql2';
import type { Pool } from 'mysql2/promise';
import { hasPhysicalKey } from './physicalKeys.js';
import { filterPathBindingSchema } from '../lib/widgetConfig.js';

const identifier = z.string().trim().min(1).max(64);
export const metricExpressionSchema = z.object({
  op: z.enum(['sub', 'add']),
  rightField: identifier
}).strict();
export type MetricExpression = z.infer<typeof metricExpressionSchema>;

export const measureDefinitionSchema = z.object({
  table: identifier,
  field: identifier,
  function: z.enum(['SUM', 'COUNT', 'COUNT_DISTINCT', 'AVG', 'MIN', 'MAX', 'SUM_RATIO']),
  expression: metricExpressionSchema.optional(),
  denominator: identifier.optional(),
  snapshotDate: z.string().date().optional(),
  rollingSnapshot: z.object({
    asOfDate: z.string().date(),
    entityKeys: z.array(identifier).min(1).max(6).refine(keys => new Set(keys).size === keys.length),
    tieBreaker: identifier,
    policy: z.enum(['carryForward', 'sameDay'])
  }).strict().optional(),
  dateField: identifier.optional(),
  dateRole: z.string().trim().min(1).max(80).optional(),
  grainKeys: z.array(identifier).min(1).max(6).refine(keys => new Set(keys).size === keys.length).optional(),
  filterPaths: z.array(filterPathBindingSchema).max(16).optional(),
  currencyCode: z.string().refine(value => currencyCode(value) === value, 'Choose a valid currency code.').optional(),
  description: z.string().trim().min(1).max(500),
  filters: z.array(z.object({
    field: identifier,
    operator: z.enum(['equals', 'notEquals', 'isNull', 'isNotNull', 'in']).optional(),
    value: z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.string().max(200))]).optional()
  }).strict()).max(8)
}).strict().refine(definition => (definition.function === 'SUM_RATIO') === Boolean(definition.denominator) &&
  (!(definition.snapshotDate || definition.rollingSnapshot) || Boolean(definition.dateField) && definition.function === 'SUM') &&
  !(definition.snapshotDate && definition.rollingSnapshot) && !(definition.currencyCode && definition.rollingSnapshot) &&
  (!definition.dateRole || Boolean(definition.dateField)),
  'Use one snapshot mode on a quantity sum with a business date. A ratio needs a denominator.');

export type MeasureDefinition = z.infer<typeof measureDefinitionSchema>;

export class MeasureReviewRequired extends Error {}

export async function getMeasureRevision(dataSourceId: string, id: string) {
  const row = await prisma.measureRevision.findFirst({ where: { id, dataSourceId } });
  if (!row) throw new MeasureReviewRequired('This measure revision is unavailable for the dashboard source.');
  return { ...row, definition: measureDefinitionSchema.parse(row.definition) };
}

export function measureFilters(definition: MeasureDefinition) {
  return definition.filters.map(filter => ({
    ...filter,
    table: definition.table,
    operator: (filter.operator ?? 'equals') as 'equals' | 'notEquals' | 'isNull' | 'isNotNull' | 'in'
  }));
}

export function measureAggregation(definition: MeasureDefinition) {
  return definition.function === 'SUM_RATIO' ? 'SUM' as const : definition.function;
}

export function measureValueSql(table: string, field: string, expression?: MetricExpression, qualifier = true) {
  const col = (name: string) => qualifier ? `${escapeId(table, true)}.${escapeId(name, true)}` : escapeId(name, true);
  if (!expression) return col(field);
  const op = expression.op === 'sub' ? '-' : '+';
  return `(COALESCE(${col(field)}, 0) ${op} COALESCE(${col(expression.rightField)}, 0))`;
}

export function ratioExpression(definition: MeasureDefinition) {
  const column = (field: string) => `${escapeId(definition.table, true)}.${escapeId(field, true)}`;
  const numExpr = measureValueSql(definition.table, definition.field, definition.expression);
  return definition.denominator
    ? `SUM(${numExpr}) / NULLIF(SUM(${column(definition.denominator)}), 0)` : undefined;
}

export const numericMeasureType = /^(tinyint|smallint|mediumint|int|bigint|decimal|numeric|float|double|real)/i;

export function checkMeasureFields(definition: MeasureDefinition, fields: Array<{ name: string; type: string }>) {
  const field = (name: string) => fields.find(column => column.name === name);
  const metric = field(definition.field);
  if (!metric || definition.filters.some(filter => !field(filter.field)) ||
      definition.grainKeys?.some(key => !field(key)) ||
      (definition.expression && !field(definition.expression.rightField)) ||
      (definition.dateField && !/^(date|timestamp)/i.test(field(definition.dateField)?.type ?? ''))) {
    throw new MeasureReviewRequired('Choose visible fields from the measure table and a valid date field.');
  }
  if (!['COUNT', 'COUNT_DISTINCT'].includes(definition.function) && !numericMeasureType.test(metric.type)) {
    throw new MeasureReviewRequired('Choose a numeric field for this aggregation.');
  }
  if (definition.expression) {
    if (['COUNT', 'COUNT_DISTINCT'].includes(definition.function)) {
      throw new MeasureReviewRequired('Computed expressions require SUM, AVG, MIN, MAX, or SUM_RATIO.');
    }
    if (!numericMeasureType.test(field(definition.expression.rightField)?.type ?? '')) {
      throw new MeasureReviewRequired('Choose a visible numeric column for the computed expression.');
    }
  }
  if (definition.denominator && !numericMeasureType.test(field(definition.denominator)?.type ?? '')) {
    throw new MeasureReviewRequired('Choose a visible numeric denominator.');
  }
}

export async function verifyMeasureGrain(definition: MeasureDefinition, getPool: () => Promise<Pool>) {
  if (definition.grainKeys && !await hasPhysicalKey(await getPool(), definition.table, definition.grainKeys)) {
    throw new MeasureReviewRequired('The declared fact grain must match a non-NULL primary or unique key on the source table.');
  }
}

export function measureBusinessDate(definition?: MeasureDefinition) {
  return definition?.dateField && definition.dateRole
    ? { field: `${definition.table}.${definition.dateField}`, role: definition.dateRole } : undefined;
}

export function decimalEvidence(value: string | number | null) {
  if (value === null) return null;
  const normalized = String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return normalized === '-0' ? '0' : normalized;
}
