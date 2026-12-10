import { z } from 'zod';

export const widgetFilterSchema = z.object({
  table: z.string().min(1),
  field: z.string().min(1),
  operator: z.enum([
    'equals',
    'notEquals',
    'contains',
    'greaterThan',
    'lessThan',
    'between',
    'in',
    'isNull',
    'isNotNull'
  ]),
  value: z.any().optional(),
  valueTo: z.any().optional(),
  sourceWidgetId: z.string().optional()
});

const sameLineFilterGroupSchema = z.object({
  relation: z.object({
    fromTable: z.string().min(1),
    fromColumn: z.string().min(1),
    toTable: z.string().min(1),
    toColumn: z.string().min(1)
  }).strict(),
  fields: z.array(z.string().min(1)).min(2, 'Choose at least two fields that must match the same child row.')
}).strict();

export type SameLineFilterGroup = z.infer<typeof sameLineFilterGroupSchema>;

export const widgetQueryConfigSchema = z.object({
  baseTable: z.string().min(1),
  currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
  customSql: z.string().optional(),
  valueField: z.string().optional(),
  labelField: z.string().optional(),
  joins: z
    .array(
      z.object({
        type: z.enum(['LEFT', 'INNER']).default('LEFT'),
        fromTable: z.string().optional(),
        fromColumn: z.string().min(1),
        relatedTable: z.string().min(1),
        toColumn: z.string().min(1)
      })
    )
    .optional(),
  dimensions: z
    .array(
      z.object({
        key: z.string().min(1),
        table: z.string().min(1),
        field: z.string().min(1),
        label: z.string().optional(),
        timeGrain: z.enum(['none', 'day', 'week', 'month', 'quarter', 'year']).optional()
      })
    )
    .optional(),
  metrics: z
    .array(
      z.object({
        key: z.string().min(1),
        table: z.string().min(1),
        field: z.string().min(1),
        label: z.string().optional(),
        function: z.enum(['SUM', 'COUNT', 'COUNT_DISTINCT', 'AVG', 'MIN', 'MAX', 'NONE']),
        format: z.string().optional()
      })
    )
    .optional(),
  filters: z.array(widgetFilterSchema).optional(),
  sameLineFilterGroups: z.array(sameLineFilterGroupSchema).optional(),
  sortBy: z.string().optional(),
  sortOrder: z.enum(['ASC', 'DESC']).optional(),
  limit: z.number().int().min(1).max(50000).optional(),
  dateField: z.object({ table: z.string().min(1), field: z.string().min(1) }).optional()
});

export const widgetPresentationSchema = z.object({
  widgetType: z.enum(['kpi', 'bar', 'line', 'area', 'donut', 'table']).optional(),
  format: z.string().optional()
});
