import api from './api';
import type { SnapshotContext } from './biTypes';
import type { WidgetQueryConfig } from './biTypes';

export interface MeasureDefinition {
  table: string;
  field: string;
  function: 'SUM' | 'COUNT' | 'COUNT_DISTINCT' | 'AVG' | 'MIN' | 'MAX' | 'SUM_RATIO';
  denominator?: string;
  snapshotDate?: string;
  rollingSnapshot?: SnapshotContext & { entityKeys: string[]; tieBreaker: string };
  dateField?: string;
  dateRole?: string;
  grainKeys?: string[];
  filterPaths?: WidgetQueryConfig['filterPathBindings'];
  currencyCode?: string;
  description: string;
  filters: Array<{ field: string; value: string }>;
}

export interface MeasureRevision {
  id: string;
  name: string;
  revision: number;
  definition: MeasureDefinition;
  evidence: { expected: string | null; observed: string | null; reference: string; snapshot?: SnapshotContext };
  createdAt: string;
}

export const measureListKey = (dashboardId: string) => ['measure-revisions', dashboardId];

export function loadMeasureRevisions(dashboardId: string, signal?: AbortSignal) {
  return api.get<MeasureRevision[]>(`/analytics-model/${dashboardId}/measures`, { signal }).then(response => response.data);
}
