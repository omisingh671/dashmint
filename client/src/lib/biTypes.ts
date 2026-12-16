export type TimeGrain = 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year';
export type AggFunction = 'SUM' | 'COUNT' | 'COUNT_DISTINCT' | 'AVG' | 'MIN' | 'MAX' | 'NONE';
export type FilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'greaterThan'
  | 'lessThan'
  | 'between'
  | 'in'
  | 'isNull'
  | 'isNotNull';

export type WidgetType = 'kpi' | 'bar' | 'line' | 'area' | 'donut' | 'table';
export type DatePreset = 'all' | '7d' | '30d' | '90d' | 'ytd' | 'fy' | 'custom';

export interface WidgetJoin {
  type: 'LEFT' | 'INNER';
  fromTable?: string;
  fromColumn: string;
  relatedTable: string;
  toColumn: string;
  preAggregate?: boolean;
}

export interface WidgetDimension {
  key: string;
  table: string;
  field: string;
  label?: string;
  timeGrain?: TimeGrain;
  fiscalStartMonth?: number;
}

export interface WidgetMetric {
  key: string;
  table: string;
  field: string;
  label?: string;
  function: AggFunction;
  format?: string;
  expression?: {
    op: 'add' | 'sub';
    rightField: string;
  };
}

export interface WidgetFilter {
  table: string;
  field: string;
  operator: FilterOperator;
  value?: unknown;
  valueTo?: unknown;
  sourceWidgetId?: string;
}

interface WidgetRelation {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}

export interface SameLineFilterGroup {
  relation: WidgetRelation;
  fields: string[];
}

interface FilterPathBinding {
  table: string;
  field: string;
  direction: 'forward' | 'reverse';
  relations: WidgetRelation[];
}

export interface SqlParameter {
  name: string;
  type: 'text' | 'date' | 'integer' | 'decimal' | 'boolean';
  defaultValue?: string | boolean | null;
  nullable?: boolean;
  binding?: { table: string; field: string; part: 'value' | 'from' | 'to' };
}

export interface DrillHierarchyLevel {
  table: string;
  field: string;
  label?: string;
  join?: WidgetJoin;
}

export interface DrillStep {
  value: string;
  label?: string;
}

export interface WidgetQueryConfig {
  measureRevisionId?: string;
  sqlParameters?: SqlParameter[];
  sqlTemplateRevisionId?: string;
  sqlFilterBindings?: Array<{ table: string; field: string; output: string; kind: 'text' | 'date' }>;
  baseTable: string;
  currencyCode?: string;
  customSql?: string;
  valueField?: string;
  labelField?: string;
  drillHierarchy?: DrillHierarchyLevel[];
  joins?: WidgetJoin[];
  dimensions?: WidgetDimension[];
  metrics?: WidgetMetric[];
  filters?: WidgetFilter[];
  sameLineFilterGroups?: SameLineFilterGroup[];
  filterPathBindings?: FilterPathBinding[];
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  limit?: number;
  dateField?: { table: string; field: string };
}

export interface WidgetLayoutConfig {
  colSpan: number;
  height?: 'sm' | 'md' | 'lg';
  order: number;
}

export type NumberScale = 'auto' | 'crore' | 'full';

export interface WidgetVisualConfig {
  format?: 'default' | 'number' | 'currency' | 'percent' | 'date';
  currencySymbol?: string;
  numberScale?: NumberScale;
  showLegend?: boolean;
  orientation?: 'vertical' | 'horizontal';
  allowTimeGrainToggle?: boolean;
}

export interface SlicerConfig {
  id: string;
  type: 'dateRange' | 'dropdown';
  table: string;
  field: string;
  label: string;
  defaultPreset?: DatePreset;
}

export interface DashboardWidgetModel {
  id: string;
  pageId: string;
  title: string;
  subtitle?: string | null;
  type: WidgetType;
  layoutJson: string;
  queryConfigJson: string;
  visualConfigJson: string;
}

export interface DashboardPageModel {
  id: string;
  dashboardId: string;
  name: string;
  sortOrder: number;
  isPublished?: boolean;
  slicersJson: string;
  widgets: DashboardWidgetModel[];
}

export interface WidgetColumnMeta {
  key: string;
  name: string;
  displayName: string;
  type: string;
  role: 'dimension' | 'metric';
  function: AggFunction;
  format?: string;
  currencyCode?: string;
  groupedCurrency?: boolean;
  timeGrain?: TimeGrain;
}

export interface SnapshotContext {
  asOfDate: string;
  policy: 'carryForward' | 'sameDay';
  fromDate?: string;
}

export function snapshotLabel(snapshot: SnapshotContext) {
  const window = snapshot.fromDate ? `${snapshot.fromDate} to ${snapshot.asOfDate}` : `As of ${snapshot.asOfDate}`;
  return `${window} · ${snapshot.policy === 'carryForward' ? 'Carry forward' : 'Same day only'}`;
}

type FilterValue = string | number | boolean | null;

export interface WidgetFilterTrace {
  source: 'page' | 'crossVisual' | 'widget' | 'measure' | 'system' | 'sqlDefault' | 'search';
  stage: 'rows' | 'relatedRows' | 'sameLine' | 'asOf' | 'snapshotRows' | 'sqlInput' | 'sqlOutput' | 'previousPeriod';
  field?: string;
  operator?: FilterOperator;
  value?: FilterValue | FilterValue[];
  valueTo?: FilterValue;
  parameter?: string;
  boundary?: 'from' | 'to';
  output?: string;
  path?: string[];
  redacted?: true;
}

export interface WidgetFilterContext {
  authoredSql: boolean;
  entries: WidgetFilterTrace[];
  businessDate?: { field: string; role: string };
}

export interface WidgetQueryResult {
  data: Record<string, unknown>[];
  columns: WidgetColumnMeta[];
  totalCount: number;
  error?: string;
  unappliedFilters?: string[];
  snapshot?: SnapshotContext;
  filterContext?: WidgetFilterContext;
  comparison?: {
    previousValue: number | string | null;
    currentValue: number | string | null;
    deltaPercent: number | string | null;
  };
}

export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isIndianCurrencySymbol(currencySymbol: string): boolean {
  return /^(?:₹|INR|RS\.?)$/i.test(currencySymbol.trim());
}

export function formatBiValue(
  val: unknown,
  format = 'default',
  currencySymbol = '$',
  numberScale: NumberScale = 'auto'
): string {
  if (val === null || val === undefined || val === '') return '—';

  if (format === 'date') {
    const d = new Date(String(val));
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString();
    }
  }

  const indianCurrency = format === 'currency' && isIndianCurrencySymbol(currencySymbol);

  if (format === 'currency' && numberScale !== 'full' && (numberScale === 'crore' || indianCurrency)) {
    const num = typeof val === 'number' ? val : Number(val);
    const threshold = numberScale === 'crore' ? 100_000 : 10_000_000;
    if (Number.isFinite(num) && Math.abs(num) >= threshold) {
      const crores = num / 10_000_000;
      const formattedCr = new Intl.NumberFormat('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }).format(crores);
      return `${currencySymbol}${formattedCr} Cr`;
    }
  }

  if (typeof val === 'string' && /^-?\d+(?:\.\d+)?$/.test(val)) {
    const [integer, fractional = ''] = val.split('.');
    const grouped = indianCurrency
      ? new Intl.NumberFormat('en-IN').format(Number(integer))
      : integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const safeGrouped = Number.isSafeInteger(Number(integer))
      ? grouped
      : integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const decimal = fractional.replace(/0+$/, '');
    if (format === 'currency') {
      return decimal ? `${currencySymbol}${safeGrouped}.${decimal.padEnd(2, '0')}` : `${currencySymbol}${safeGrouped}`;
    }
    if (format === 'number') return decimal ? `${safeGrouped}.${decimal}` : safeGrouped;
    if (format === 'percent' && !Number.isSafeInteger(Number(integer))) return `${val}%`;
  }

  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isNaN(num) && typeof val !== 'boolean') {
    if (format === 'currency') {
      const formatted = new Intl.NumberFormat(indianCurrency ? 'en-IN' : 'en-US', {
        minimumFractionDigits: Number.isInteger(num) ? 0 : 2,
        maximumFractionDigits: 2
      }).format(num);
      return `${currencySymbol}${formatted}`;
    }
    if (format === 'percent') {
      return `${num.toFixed(1)}%`;
    }
    if (format === 'number' || typeof val === 'number') {
      return new Intl.NumberFormat('en-US', {
        maximumFractionDigits: 2
      }).format(num);
    }
  }

  return String(val);
}

export function formatCompactNumber(val: number): string {
  if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return String(Math.round(val * 100) / 100);
}

export function computeDatePresetRange(preset: DatePreset): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);

  if (preset === 'all' || preset === 'custom') {
    return { from: '', to: '' };
  }
  if (preset === 'ytd') {
    return { from: `${now.getFullYear()}-01-01`, to };
  }
  if (preset === 'fy') {
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const fyStartYear = currentMonth >= 4 ? currentYear : currentYear - 1;
    return { from: `${fyStartYear}-04-01`, to: `${fyStartYear + 1}-03-31` };
  }
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  const fromDate = new Date(now.getTime() - days * 86400000);
  return { from: fromDate.toISOString().slice(0, 10), to };
}
