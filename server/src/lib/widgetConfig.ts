import { z } from 'zod';
import { sqlParametersSchema } from './sqlParameters.js';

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

const widgetRelationSchema = z.object({
  fromTable: z.string().min(1),
  fromColumn: z.string().min(1),
  toTable: z.string().min(1),
  toColumn: z.string().min(1)
}).strict();

const sameLineFilterGroupSchema = z.object({
  relation: widgetRelationSchema,
  fields: z.array(z.string().min(1)).min(2, 'Choose at least two fields that must match the same child row.')
}).strict();

export const filterPathBindingSchema = z.object({
  table: z.string().min(1),
  field: z.string().min(1),
  direction: z.enum(['forward', 'reverse']),
  relations: z.array(widgetRelationSchema).min(1).max(3)
}).strict();

export type WidgetRelation = z.infer<typeof widgetRelationSchema>;
export type SameLineFilterGroup = z.infer<typeof sameLineFilterGroupSchema>;
export type FilterPathBinding = z.infer<typeof filterPathBindingSchema>;

const drillLevelSchema = z.object({
  table: z.string().min(1),
  field: z.string().min(1),
  label: z.string().optional(),
  join: z.object({
    type: z.enum(['LEFT', 'INNER']).default('LEFT'),
    fromTable: z.string().optional(),
    fromColumn: z.string().min(1),
    relatedTable: z.string().min(1),
    toColumn: z.string().min(1)
  }).optional()
}).strict();

export const widgetQueryConfigSchema = z.object({
  baseTable: z.string().min(1),
  measureRevisionId: z.string().uuid().optional(),
  currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
  customSql: z.string().optional(),
  sqlParameters: sqlParametersSchema.optional(),
  sqlTemplateRevisionId: z.string().uuid().optional(),
  sqlFilterBindings: z.array(z.object({
    table: z.string().min(1), field: z.string().min(1), output: z.string().min(1), kind: z.enum(['text', 'date'])
  }).strict()).max(16).optional(),
  valueField: z.string().optional(),
  labelField: z.string().optional(),
  drillHierarchy: z.array(drillLevelSchema).max(5).optional(),
  joins: z
    .array(
      z.object({
        type: z.enum(['LEFT', 'INNER']).default('LEFT'),
        fromTable: z.string().optional(),
        fromColumn: z.string().min(1),
        relatedTable: z.string().min(1),
        toColumn: z.string().min(1),
        preAggregate: z.boolean().optional()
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
        timeGrain: z.enum(['none', 'day', 'week', 'month', 'quarter', 'year']).optional(),
        fiscalStartMonth: z.number().int().min(1).max(12).optional()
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
        format: z.string().optional(),
        expression: z.object({
          op: z.enum(['sub', 'add']),
          rightField: z.string().min(1).max(64)
        }).strict().optional()
      })
    )
    .optional(),
  filters: z.array(widgetFilterSchema).optional(),
  sameLineFilterGroups: z.array(sameLineFilterGroupSchema).optional(),
  filterPathBindings: z.array(filterPathBindingSchema).optional(),
  sortBy: z.string().optional(),
  sortOrder: z.enum(['ASC', 'DESC']).optional(),
  limit: z.number().int().min(1).max(50000).optional(),
  dateField: z.object({ table: z.string().min(1), field: z.string().min(1) }).optional()
}).superRefine((config, ctx) => {
  const bindings = config.sqlFilterBindings ?? [];
  if ((config.sqlParameters?.length || config.sqlTemplateRevisionId) && !config.customSql?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['sqlParameters'], message: 'SQL parameters require an authored SQL widget.' });
  }
  if (config.sqlParameters?.some(parameter => bindings.some(binding =>
    binding.table === parameter.binding?.table && binding.field === parameter.binding.field))) {
    ctx.addIssue({ code: 'custom', path: ['sqlParameters'], message: 'Bind a filter to either a named SQL parameter or a SQL output column.' });
  }
  if (bindings.length && (!config.customSql?.trim() || new Set(bindings.map(binding => `${binding.table}.${binding.field}`)).size !== bindings.length)) {
    ctx.addIssue({ code: 'custom', path: ['sqlFilterBindings'], message: 'Bind each input field once on an authored SQL widget.' });
  }
});

export type SqlFilterBinding = NonNullable<z.infer<typeof widgetQueryConfigSchema>['sqlFilterBindings']>[number];

export const widgetPresentationSchema = z.object({
  widgetType: z.enum(['kpi', 'bar', 'line', 'area', 'donut', 'table']).optional(),
  format: z.string().optional()
});
