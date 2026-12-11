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
export const savedWidgetOptionsSchema = z.object({
  ...runtimeOptions,
  timeGrain: z.enum(['day', 'week', 'month']).optional()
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

  for (const filter of requested?.crossFilters || []) {
    const origin = page.widgets.get(filter.sourceWidgetId);
    const dimension = origin?.config?.dimensions?.[0];
    if (!origin || origin.type === 'kpi' || origin.type === 'table' || origin.config?.customSql ||
      !dimension || (dimension.timeGrain && dimension.timeGrain !== 'none') ||
      dimension.table !== filter.table || dimension.field !== filter.field) {
      throw new SavedWidgetError('This chart selection is not available on the saved dashboard page.');
    }
  }

  const { timeGrain, crossFilters, ...options } = requested || {};
  const { config } = widget;
  if (options.sortBy && !config.customSql) {
    const outputs = [...(config.dimensions || []), ...(config.metrics || [])];
    if (!outputs.some(column => options.sortBy === column.key || options.sortBy === `${column.table}.${column.field}`)) {
      throw new SavedWidgetError('Sort by a column displayed in the saved widget.');
    }
  }

  let queryConfig = config;
  if (timeGrain) {
    const [first, ...otherDimensions] = config.dimensions || [];
    if (config.customSql || !first?.timeGrain || first.timeGrain === 'none') {
      throw new SavedWidgetError('This widget has no saved time series to group.');
    }
    queryConfig = { ...config, dimensions: [{ ...first, timeGrain }, ...otherDimensions] };
  }
  const runtime: WidgetRuntimeParams = {
    ...options, crossFilters: crossFilters?.filter(filter => filter.sourceWidgetId !== widgetId),
    widgetType: widget.type, format: widget.format
  };
  return { title: widget.title, queryConfig, runtime };
}
