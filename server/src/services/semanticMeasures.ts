import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { currencyCode } from './currencyScope.js';
import { escapeId } from 'mysql2';

const identifier = z.string().trim().min(1).max(64);
export const measureDefinitionSchema = z.object({
  table: identifier,
  field: identifier,
  function: z.enum(['SUM', 'COUNT', 'COUNT_DISTINCT', 'AVG', 'MIN', 'MAX', 'SUM_RATIO']),
  denominator: identifier.optional(),
  snapshotDate: z.string().date().optional(),
  rollingSnapshot: z.object({
    asOfDate: z.string().date(),
    entityKeys: z.array(identifier).min(1).max(6).refine(keys => new Set(keys).size === keys.length),
    tieBreaker: identifier,
    policy: z.enum(['carryForward', 'sameDay'])
  }).strict().optional(),
  dateField: identifier.optional(),
  currencyCode: z.string().refine(value => currencyCode(value) === value, 'Choose a valid currency code.').optional(),
  description: z.string().trim().min(1).max(500),
  filters: z.array(z.object({ field: identifier, value: z.string().max(200) }).strict()).max(8)
}).strict().refine(definition => (definition.function === 'SUM_RATIO') === Boolean(definition.denominator) &&
  (!(definition.snapshotDate || definition.rollingSnapshot) || Boolean(definition.dateField) && definition.function === 'SUM') &&
  !(definition.snapshotDate && definition.rollingSnapshot) && !(definition.currencyCode && definition.rollingSnapshot),
  'Use one snapshot mode on a quantity sum with a business date. A ratio needs a denominator.');

export type MeasureDefinition = z.infer<typeof measureDefinitionSchema>;

export class MeasureReviewRequired extends Error {}

export async function getMeasureRevision(dataSourceId: string, id: string) {
  const row = await prisma.measureRevision.findFirst({ where: { id, dataSourceId } });
  if (!row) throw new MeasureReviewRequired('This measure revision is unavailable for the dashboard source.');
  return { ...row, definition: measureDefinitionSchema.parse(row.definition) };
}

export function measureFilters(definition: MeasureDefinition) {
  return definition.filters.map(filter => ({ ...filter, table: definition.table, operator: 'equals' as const }));
}

export function measureAggregation(definition: MeasureDefinition) {
  return definition.function === 'SUM_RATIO' ? 'SUM' as const : definition.function;
}

export function ratioExpression(definition: MeasureDefinition) {
  const column = (field: string) => `${escapeId(definition.table, true)}.${escapeId(field, true)}`;
  return definition.denominator
    ? `SUM(${column(definition.field)}) / NULLIF(SUM(${column(definition.denominator)}), 0)` : undefined;
}

export const numericMeasureType = /^(tinyint|smallint|mediumint|int|bigint|decimal|numeric|float|double|real)/i;

export function checkMeasureFields(definition: MeasureDefinition, fields: Array<{ name: string; type: string }>) {
  const field = (name: string) => fields.find(column => column.name === name);
  const metric = field(definition.field);
  if (!metric || definition.filters.some(filter => !field(filter.field)) ||
      (definition.dateField && !/^(date|timestamp)/i.test(field(definition.dateField)?.type ?? ''))) {
    throw new MeasureReviewRequired('Choose visible fields from the measure table and a valid date field.');
  }
  if (!['COUNT', 'COUNT_DISTINCT'].includes(definition.function) && !numericMeasureType.test(metric.type)) {
    throw new MeasureReviewRequired('Choose a numeric field for this aggregation.');
  }
  if (definition.denominator && !numericMeasureType.test(field(definition.denominator)?.type ?? '')) {
    throw new MeasureReviewRequired('Choose a visible numeric denominator.');
  }
}

export function decimalEvidence(value: string | number | null) {
  if (value === null) return null;
  const normalized = String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return normalized === '-0' ? '0' : normalized;
}
