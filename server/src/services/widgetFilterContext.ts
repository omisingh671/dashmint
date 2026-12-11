import type { FilterOperator } from './biQuery.js';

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

export function filterValue(value: unknown): FilterValue | undefined {
  return value === null || typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ? value : undefined;
}

export function traceValues(value: unknown, valueTo: unknown, redacted: boolean) {
  if (redacted) return { redacted: true as const };
  return {
    value: Array.isArray(value) ? value.map(filterValue).filter(item => item !== undefined) : filterValue(value),
    valueTo: filterValue(valueTo)
  };
}
