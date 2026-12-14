import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { widgetFilterSchema, widgetQueryConfigSchema } from '../lib/widgetConfig.js';
import type { WidgetQueryConfig, WidgetRuntimeParams } from './biQuery.js';

const runtimeOptions = {
  page: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(50000).optional(),
  search: z.string().optional(),
  sortBy: z.string().optional(),
  sortOrder: z.enum(['ASC', 'DESC']).optional(),
  includeTotal: z.boolean().optional(),
  includeComparison: z.boolean().optional()
};

export const previewRuntimeSchema = z.object({
  ...runtimeOptions,
  slicers: z.array(widgetFilterSchema).optional(),
  crossFilters: z.array(widgetFilterSchema).optional()
}).optional();

const fieldRef = { table: z.string().min(1), field: z.string().min(1) };
const calendarDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const drillStepSchema = z.object({
  value: z.string().min(1).max(200),
  label: z.string().max(120).optional()
}).strict();

export const savedWidgetOptionsSchema = z.object({
  ...runtimeOptions,
  timeGrain: z.enum(['day', 'week', 'month']).optional(),
  drillPath: z.array(drillStepSchema).max(4).optional()
}).strict();
export const savedWidgetRuntimeSchema = savedWidgetOptionsSchema.extend({
  slicers: z.array(z.discriminatedUnion('operator', [
    z.object({ ...fieldRef, operator: z.literal('between'), value: calendarDay.optional(), valueTo: calendarDay.optional() }),
    z.object({ ...fieldRef, operator: z.literal('in'), value: z.array(z.string()).min(1).max(200) }),
    z.object({ ...fieldRef, operator: z.literal('equals'), value: z.string() })
  ])).optional(),
  crossFilters: z.array(z.object({
    ...fieldRef, operator: z.literal('equals'), value: z.string(), sourceWidgetId: z.string().min(1)
  })).optional()
}).optional();

const slicerDefinition = z.object({
  ...fieldRef, id: z.string().min(1), type: z.enum(['dateRange', 'dropdown'])
});

export class SavedWidgetError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

function parseStoredJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function readSavedWidgetConfig(text: string): WidgetQueryConfig | null {
  const parsed = widgetQueryConfigSchema.safeParse(parseStoredJson(text));
  return parsed.success ? parsed.data : null;
}

export async function loadSavedWidgetPage(dashboardId: string, pageId: string, includeDrafts = true) {
  const page = await prisma.dashboardPage.findFirst({
    where: includeDrafts ? { id: pageId, dashboardId } : { id: pageId, dashboardId, isPublished: true },
    select: { slicersJson: true, widgets: { select: { id: true, title: true, type: true, queryConfigJson: true, visualConfigJson: true } } }
  });
  if (!page) throw new SavedWidgetError('Dashboard page not found.', 404);
  const rawSlicers = parseStoredJson(page.slicersJson);
  const slicers = (Array.isArray(rawSlicers) ? rawSlicers : []).flatMap(raw => {
    const parsed = slicerDefinition.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
  const widgets = new Map(page.widgets.map(widget => [
    widget.id, {
      title: widget.title, type: widget.type, config: readSavedWidgetConfig(widget.queryConfigJson),
      format: z.object({ format: z.string().optional() }).safeParse(parseStoredJson(widget.visualConfigJson)).data?.format
    }
  ]));
  return { slicers, widgets };
}

type SavedPage = Awaited<ReturnType<typeof loadSavedWidgetPage>>;

const TIME_DRILL_CHAIN = ['year', 'quarter', 'month', 'day'] as const;

export function periodLabelToDateBounds(
  label: string,
  fiscalStartMonth = 1
): { from: string; to: string } | null {
  const startMonth = Number.isInteger(fiscalStartMonth) && fiscalStartMonth >= 2 && fiscalStartMonth <= 12
    ? fiscalStartMonth
    : 1;
  const isoFmt = (d: Date) => d.toISOString().slice(0, 10);

  const dayMatch = label.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dayMatch) return { from: dayMatch[1], to: dayMatch[1] };

  const monthMatch = label.match(/^(\d{4})-(\d{2})$/);
  if (monthMatch) {
    const y = Number(monthMatch[1]);
    const m = Number(monthMatch[2]);
    if (m < 1 || m > 12) return null;
    return {
      from: isoFmt(new Date(Date.UTC(y, m - 1, 1))),
      to: isoFmt(new Date(Date.UTC(y, m, 0)))
    };
  }

  const weekMatch = label.match(/^(\d{4})-W(\d{2})$/);
  if (weekMatch) {
    const y = Number(weekMatch[1]);
    const w = Number(weekMatch[2]);
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const jan4Day = jan4.getUTCDay() || 7;
    const week1Monday = new Date(Date.UTC(y, 0, 4 - jan4Day + 1));
    const fromDate = new Date(week1Monday.getTime() + (w - 1) * 7 * 86400000);
    const toDate = new Date(fromDate.getTime() + 6 * 86400000);
    return { from: isoFmt(fromDate), to: isoFmt(toDate) };
  }

  const calQuarter = label.match(/^(\d{4})-Q([1-4])$/);
  if (calQuarter) {
    const y = Number(calQuarter[1]);
    const q = Number(calQuarter[2]);
    const m0 = (q - 1) * 3;
    return {
      from: isoFmt(new Date(Date.UTC(y, m0, 1))),
      to: isoFmt(new Date(Date.UTC(y, m0 + 3, 0)))
    };
  }

  const fyQuarter = label.match(/^FY(\d{4})-Q([1-4])$/);
  if (fyQuarter) {
    const fy = Number(fyQuarter[1]);
    const fq = Number(fyQuarter[2]);
    const mOffset = startMonth - 1 + (fq - 1) * 3;
    return {
      from: isoFmt(new Date(Date.UTC(fy, mOffset, 1))),
      to: isoFmt(new Date(Date.UTC(fy, mOffset + 3, 0)))
    };
  }

  const fyYear = label.match(/^FY(\d{4})$/);
  if (fyYear) {
    const fy = Number(fyYear[1]);
    return {
      from: isoFmt(new Date(Date.UTC(fy, startMonth - 1, 1))),
      to: isoFmt(new Date(Date.UTC(fy, startMonth - 1 + 12, 0)))
    };
  }

  const calYear = label.match(/^(\d{4})$/);
  if (calYear) {
    const y = Number(calYear[1]);
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }

  return null;
}

export function applyDrillPath(
  config: WidgetQueryConfig,
  drillPath: Array<{ value: string; label?: string }>
): WidgetQueryConfig {
  if (!drillPath.length) return config;
  if (config.customSql) {
    throw new SavedWidgetError('Drill-down is not available on custom SQL widgets.');
  }

  const hierarchy = config.drillHierarchy;
  if (hierarchy && hierarchy.length > 1) {
    if (drillPath.length >= hierarchy.length) {
      throw new SavedWidgetError('Already at the deepest drill-down level.');
    }
    const nextJoins = [...(config.joins || [])];
    const nextFilters = [...(config.filters || [])];
    const ensureJoin = (join?: NonNullable<WidgetQueryConfig['drillHierarchy']>[number]['join']) => {
      if (!join) return;
      if (!nextJoins.some(j => j.relatedTable === join.relatedTable && j.fromColumn === join.fromColumn && j.toColumn === join.toColumn)) {
        nextJoins.push({
          type: join.type || 'LEFT',
          fromTable: join.fromTable || config.baseTable,
          fromColumn: join.fromColumn,
          relatedTable: join.relatedTable,
          toColumn: join.toColumn
        });
      }
    };

    for (let i = 0; i < drillPath.length; i++) {
      const level = hierarchy[i];
      ensureJoin(level.join);
      nextFilters.push({
        table: level.table,
        field: level.field,
        operator: 'equals',
        value: drillPath[i].value
      });
    }

    const target = hierarchy[drillPath.length];
    ensureJoin(target.join);
    const prevDim = config.dimensions?.[0];
    const restDims = (config.dimensions || []).slice(1);
    return {
      ...config,
      joins: nextJoins,
      filters: nextFilters,
      dimensions: [
        {
          key: prevDim?.key || 'group_key',
          table: target.table,
          field: target.field,
          label: target.label || target.field,
          timeGrain: 'none'
        },
        ...restDims
      ]
    };
  }

  // Fallback: automatic time-hierarchy drill-down (year -> quarter -> month -> day, or week -> day)
  const firstDim = config.dimensions?.[0];
  const grain = firstDim?.timeGrain;
  if (!firstDim || !grain || grain === 'none' || grain === 'day') {
    throw new SavedWidgetError('This chart has no drill-down hierarchy configured.');
  }

  const startIdx = grain === 'week' ? -1 : TIME_DRILL_CHAIN.indexOf(grain);
  const grainsSeq = grain === 'week'
    ? (['week', 'day'] as const)
    : TIME_DRILL_CHAIN.slice(Math.max(0, startIdx));
  if (drillPath.length >= grainsSeq.length) {
    throw new SavedWidgetError('Already at the deepest time grain.');
  }

  const nextFilters = [...(config.filters || [])];
  for (let i = 0; i < drillPath.length; i++) {
    const bounds = periodLabelToDateBounds(drillPath[i].value, firstDim.fiscalStartMonth);
    if (!bounds) {
      throw new SavedWidgetError(`Invalid drill-down period "${drillPath[i].value}".`);
    }
    nextFilters.push({
      table: firstDim.table,
      field: firstDim.field,
      operator: 'between',
      value: bounds.from,
      valueTo: bounds.to
    });
  }

  const targetGrain = grainsSeq[drillPath.length];
  return {
    ...config,
    filters: nextFilters,
    dimensions: [
      { ...firstDim, timeGrain: targetGrain },
      ...(config.dimensions || []).slice(1)
    ]
  };
}

export function resolveSavedWidget(page: SavedPage, widgetId: string, requested: z.infer<typeof savedWidgetRuntimeSchema>) {
  const widget = page.widgets.get(widgetId);
  if (!widget) throw new SavedWidgetError('Widget not found on this dashboard page.', 404);
  if (!widget.config) throw new SavedWidgetError('The saved widget configuration is invalid. Ask a super admin to edit it.');

  for (const filter of requested?.slicers || []) {
    const expectedType = filter.operator === 'between' ? 'dateRange' : 'dropdown';
    if (!page.slicers.some(slicer =>
      slicer.type === expectedType && slicer.table === filter.table && slicer.field === filter.field
    )) {
      throw new SavedWidgetError('This filter is not available on the saved dashboard page.');
    }
  }

  const { timeGrain, drillPath, crossFilters, ...options } = requested || {};
  let queryConfig = drillPath?.length ? applyDrillPath(widget.config, drillPath) : widget.config;

  for (const filter of crossFilters || []) {
    const origin = page.widgets.get(filter.sourceWidgetId);
    const dimension = origin?.config?.dimensions?.[0];
    if (!origin || origin.type === 'kpi' || origin.type === 'table' || origin.config?.customSql ||
      !dimension || (dimension.timeGrain && dimension.timeGrain !== 'none') ||
      dimension.table !== filter.table || dimension.field !== filter.field) {
      throw new SavedWidgetError('This chart selection is not available on the saved dashboard page.');
    }
  }

  if (options.sortBy && !queryConfig.customSql) {
    const outputs = [...(queryConfig.dimensions || []), ...(queryConfig.metrics || [])];
    if (!outputs.some(column => options.sortBy === column.key || options.sortBy === `${column.table}.${column.field}`)) {
      throw new SavedWidgetError('Sort by a column displayed in the saved widget.');
    }
  }

  if (timeGrain && !drillPath?.length) {
    const [first, ...otherDimensions] = queryConfig.dimensions || [];
    if (queryConfig.customSql || !first?.timeGrain || first.timeGrain === 'none') {
      throw new SavedWidgetError('This widget has no saved time series to group.');
    }
    queryConfig = { ...queryConfig, dimensions: [{ ...first, timeGrain }, ...otherDimensions] };
  }
  const runtime: WidgetRuntimeParams = {
    ...options, crossFilters: crossFilters?.filter(filter => filter.sourceWidgetId !== widgetId),
    widgetType: widget.type, format: widget.format
  };
  return { title: widget.title, queryConfig, runtime };
}

export async function buildDrillThroughDetailConfig(
  dashboardId: string,
  queryConfig: WidgetQueryConfig,
  clickedValue?: string
): Promise<WidgetQueryConfig> {
  if (queryConfig.customSql?.trim()) {
    throw new SavedWidgetError('Row-level drill-through is unavailable for custom SQL widgets.');
  }

  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { dataSourceId: true }
  });
  if (!dashboard?.dataSourceId) {
    throw new SavedWidgetError('Dashboard has no linked data source.', 404);
  }

  const baseModel = await prisma.schemaModel.findFirst({
    where: {
      dataSourceId: dashboard.dataSourceId,
      name: queryConfig.baseTable,
      isVisible: true
    },
    include: {
      fields: {
        where: { isVisible: true },
        orderBy: [{ isPrimaryKey: 'desc' }, { name: 'asc' }]
      }
    }
  });
  if (!baseModel || baseModel.fields.length === 0) {
    throw new SavedWidgetError(`No visible fields are available on '${queryConfig.baseTable}'.`, 404);
  }

  const detailFields = baseModel.fields
    .filter(f => f.semanticRole !== 'text')
    .slice(0, 10);
  const selectedFields = detailFields.length > 0 ? detailFields : baseModel.fields.slice(0, 10);

  const nextJoins = [...(queryConfig.joins || [])];
  const nextFilters = [...(queryConfig.filters || [])];

  if (queryConfig.currencyCode) {
    const currField = baseModel.fields.find(f => /^(currency|currency_?code|iso_?currency)$/i.test(f.name));
    if (currField && !nextFilters.some(f => f.table === baseModel.name && f.field === currField.name)) {
      nextFilters.push({
        table: baseModel.name,
        field: currField.name,
        operator: 'equals',
        value: queryConfig.currencyCode
      });
    }
  }

  const primaryDim = queryConfig.dimensions?.[0];
  if (clickedValue !== undefined && clickedValue !== '' && primaryDim) {
    if (primaryDim.timeGrain && primaryDim.timeGrain !== 'none') {
      const bounds = periodLabelToDateBounds(clickedValue, primaryDim.fiscalStartMonth);
      if (!bounds) {
        throw new SavedWidgetError(`Cannot drill through on period value "${clickedValue}".`);
      }
      nextFilters.push({
        table: primaryDim.table,
        field: primaryDim.field,
        operator: 'between',
        value: bounds.from,
        valueTo: bounds.to
      });
    } else {
      nextFilters.push({
        table: primaryDim.table,
        field: primaryDim.field,
        operator: 'equals',
        value: clickedValue
      });
    }
  }

  const sortField =
    selectedFields.find(f => f.semanticRole === 'date') ||
    selectedFields.find(f => f.isPrimaryKey) ||
    selectedFields[0];

  return {
    baseTable: baseModel.name,
    joins: nextJoins,
    dimensions: selectedFields.map(f => ({
      key: `col_${f.name}`,
      table: baseModel.name,
      field: f.name,
      label: f.displayName,
      timeGrain: 'none'
    })),
    metrics: [],
    filters: nextFilters,
    ...(queryConfig.sameLineFilterGroups ? { sameLineFilterGroups: queryConfig.sameLineFilterGroups } : {}),
    ...(queryConfig.filterPathBindings ? { filterPathBindings: queryConfig.filterPathBindings } : {}),
    sortBy: `col_${sortField.name}`,
    sortOrder: 'DESC'
  };
}
