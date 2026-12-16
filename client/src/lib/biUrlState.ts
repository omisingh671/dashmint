import { DatePreset, TimeGrain } from '@/lib/biTypes';
import type { CrossFilterState, DateRangeState } from '@/store/biFilterStore';

const VALID_DATE_PRESETS = new Set<DatePreset>(['all', '7d', '30d', '90d', 'ytd', 'fy', 'custom']);
const VALID_TIME_GRAINS = new Set<TimeGrain>(['day', 'week', 'month']);
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HISTORY_KEY = /^[\da-f]{32}$/i;

export interface ParsedDashboardUrlState {
  pageId: string;
  datePreset: DatePreset | null;
  dateFrom: string;
  dateTo: string;
  privateFilterKey?: string;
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
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const privateFilterKey = params.get('view');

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
    dateFrom: validCalendarDay(from) ? from : '',
    dateTo: validCalendarDay(to) ? to : '',
    privateFilterKey: privateFilterKey && HISTORY_KEY.test(privateFilterKey) ? privateFilterKey : undefined,
    timeGrainOverrides
  };
}

function validCalendarDay(value: string) {
  if (!CALENDAR_DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export interface DashboardPrivateFilters {
  dropdownSelections: Record<string, string[]>;
  crossFilter: CrossFilterState | null;
  roleDateRanges?: Record<string, Pick<DateRangeState, 'from' | 'to'>>;
}

interface DashboardHistoryFilters extends DashboardPrivateFilters {
  scope: string;
  key: string;
}

export function buildDashboardHistoryState(scope: string, key: string, filters: DashboardPrivateFilters) {
  return { dashmintFilters: { scope, key, ...filters } };
}

export function readDashboardHistoryFilters(state: unknown, scope: string, key?: string): DashboardPrivateFilters | undefined {
  if (!key || !state || typeof state !== 'object') return;
  const saved = (state as { dashmintFilters?: DashboardHistoryFilters }).dashmintFilters;
  if (saved?.scope === scope && saved.key === key) {
    return { dropdownSelections: saved.dropdownSelections, crossFilter: saved.crossFilter,
      ...(saved.roleDateRanges && { roleDateRanges: saved.roleDateRanges }) };
  }
}

export function buildDashboardUrlQuery(args: {
  pageId: string;
  defaultPageId: string;
  defaultPreset: DatePreset;
  dateRange: DateRangeState;
  privateFilterKey?: string;
  timeGrainOverrides: Record<string, TimeGrain>;
}): string {
  const params = new URLSearchParams();

  if (args.pageId && args.pageId !== args.defaultPageId) {
    params.set('page', args.pageId);
  }

  if (args.dateRange.preset !== args.defaultPreset || args.dateRange.preset === 'custom') {
    params.set('dr', args.dateRange.preset);
  }
  if (args.dateRange.preset === 'custom') {
    if (args.dateRange.from) params.set('from', args.dateRange.from);
    if (args.dateRange.to) params.set('to', args.dateRange.to);
  }

  if (args.privateFilterKey) params.set('view', args.privateFilterKey);

  if (Object.keys(args.timeGrainOverrides).length > 0) {
    params.set('tg', JSON.stringify(args.timeGrainOverrides));
  }

  return params.toString();
}
