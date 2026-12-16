'use client';

import { createContext, useContext } from 'react';
import { SchemaModelMeta, TableRelationMeta } from '@/lib/types';

export interface DashboardConfigResponse {
  id: string;
  name: string;
  description?: string | null;
  dataSource?: {
    id: string;
    name: string;
    database: string;
    currencySymbol?: string;
    aiExternalConsent?: boolean;
    restrictedSqlConfigured?: boolean;
    lastSyncedAt?: string | null;
    dashboards?: Array<{ id: string; name: string }>;
    relations?: TableRelationMeta[];
  } | null;
  rulesetRuleCount?: number;
  connection?: { host: string; port: number; username: string; database: string; sslEnabled: boolean } | null;
  models?: SchemaModelMeta[];
}

export interface DashboardConfigContextValue {
  dashboardId: string;
  dashboard?: DashboardConfigResponse;
  refetch: () => void;
  setDirtyState: (sectionKey: string, dirty: boolean, onDiscard?: () => void) => void;
  hasUnsavedChanges: boolean;
  navigateWithDraftGuard: (href: string) => void;
}

export const DashboardConfigContext = createContext<DashboardConfigContextValue | null>(null);

export function useDashboardConfig(): DashboardConfigContextValue {
  const ctx = useContext(DashboardConfigContext);
  if (!ctx) {
    throw new Error('useDashboardConfig must be used inside DashboardConfigLayout');
  }
  return ctx;
}
