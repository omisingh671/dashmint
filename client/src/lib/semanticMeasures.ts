import api from './api';

export interface MeasureDefinition {
  table: string;
  field: string;
  function: 'SUM' | 'COUNT' | 'COUNT_DISTINCT' | 'AVG' | 'MIN' | 'MAX' | 'SUM_RATIO';
  denominator?: string;
  snapshotDate?: string;
  dateField?: string;
  currencyCode?: string;
  description: string;
  filters: Array<{ field: string; value: string }>;
}

export interface MeasureRevision {
  id: string;
  name: string;
  revision: number;
  definition: MeasureDefinition;
  evidence: { expected: string | null; observed: string | null; reference: string };
  createdAt: string;
}

export const measureListKey = (dashboardId: string) => ['measure-revisions', dashboardId];

export function loadMeasureRevisions(dashboardId: string, signal?: AbortSignal) {
  return api.get<MeasureRevision[]>(`/analytics-model/${dashboardId}/measures`, { signal }).then(response => response.data);
}
