import { DatePreset, TimeGrain } from '@/lib/biTypes';
import type { CrossFilterState, DateRangeState } from '@/store/biFilterStore';

const VALID_DATE_PRESETS = new Set<DatePreset>(['all', '7d', '30d', '90d', 'ytd', 'custom']);
const VALID_TIME_GRAINS = new Set<TimeGrain>(['none', 'day', 'week', 'month', 'quarter', 'year']);

export interface ParsedDashboardUrlState {
  pageId: string;
  datePreset: DatePreset | null;
  dateFrom: string;
  dateTo: string;
  dropdownSelections: Record<string, string[]>;
  crossFilter: CrossFilterState | null;
  timeGrainOverrides: Record<string, TimeGrain>;
}

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function parseDashboardUrlParams(params: Pick<URLSearchParams, 'get'>): ParsedDashboardUrlState {
  const pageId = params.get('page') || '';
  const drParam = params.get('dr');
  const datePreset = drParam && VALID_DATE_PRESETS.has(drParam as DatePreset) ? (drParam as DatePreset) : null;
  const dateFrom = params.get('from') || '';
  const dateTo = params.get('to') || '';

  const dropdownSelections: Record<string, string[]> = {};
  const rawDropdowns = safeJsonParse<unknown>(params.get('dd'));
  if (rawDropdowns && typeof rawDropdowns === 'object' && !Array.isArray(rawDropdowns)) {
    for (const [key, val] of Object.entries(rawDropdowns)) {
      if (Array.isArray(val)) {
        const clean = val.filter((item): item is string => typeof item === 'string' && item.length > 0);
        if (clean.length > 0) {
          dropdownSelections[key] = clean;
        }
      }
    }
  }

  let crossFilter: CrossFilterState | null = null;
  const rawCf = safeJsonParse<unknown>(params.get('cf'));
  if (rawCf && typeof rawCf === 'object' && !Array.isArray(rawCf)) {
    const cf = rawCf as Record<string, unknown>;
    if (
      typeof cf.table === 'string' &&
      typeof cf.field === 'string' &&
      typeof cf.value === 'string' &&
      typeof cf.label === 'string' &&
      typeof cf.sourceWidgetId === 'string'
    ) {
      crossFilter = {
        table: cf.table,
        field: cf.field,
        value: cf.value,
        label: cf.label,
        sourceWidgetId: cf.sourceWidgetId
      };
    }
  }

  const timeGrainOverrides: Record<string, TimeGrain> = {};
  const rawTg = safeJsonParse<unknown>(params.get('tg'));
  if (rawTg && typeof rawTg === 'object' && !Array.isArray(rawTg)) {
    for (const [key, val] of Object.entries(rawTg)) {
      if (typeof val === 'string' && VALID_TIME_GRAINS.has(val as TimeGrain)) {
        timeGrainOverrides[key] = val as TimeGrain;
      }
    }
  }

  return {
    pageId,
    datePreset,
    dateFrom,
    dateTo,
    dropdownSelections,
    crossFilter,
    timeGrainOverrides
  };
}

export function buildDashboardUrlQuery(args: {
  pageId: string;
  defaultPageId: string;
  defaultPreset: DatePreset;
  dateRange: DateRangeState;
  dropdownSelections: Record<string, string[]>;
  crossFilter: CrossFilterState | null;
  timeGrainOverrides: Record<string, TimeGrain>;
}): string {
  const params = new URLSearchParams();

  if (args.pageId && args.pageId !== args.defaultPageId) {
    params.set('page', args.pageId);
  }

  if (args.dateRange.preset !== args.defaultPreset) {
    params.set('dr', args.dateRange.preset);
  }
  if (args.dateRange.preset === 'custom') {
    if (args.dateRange.from) params.set('from', args.dateRange.from);
    if (args.dateRange.to) params.set('to', args.dateRange.to);
  }

  const cleanDropdowns: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(args.dropdownSelections)) {
    if (v && v.length > 0) cleanDropdowns[k] = v;
  }
  if (Object.keys(cleanDropdowns).length > 0) {
    params.set('dd', JSON.stringify(cleanDropdowns));
  }

  if (args.crossFilter) {
    params.set('cf', JSON.stringify(args.crossFilter));
  }

  if (Object.keys(args.timeGrainOverrides).length > 0) {
    params.set('tg', JSON.stringify(args.timeGrainOverrides));
  }

  return params.toString();
}
