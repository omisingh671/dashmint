import { AxiosError } from 'axios';

export interface ApiErrorBody {
  error?: string;
}

export type ApiAxiosError = AxiosError<ApiErrorBody>;

export function getApiErrorMessage(err: unknown, fallback: string): string {
  const ax = err as ApiAxiosError | undefined;
  return ax?.response?.data?.error || fallback;
}

export interface SchemaFieldMeta {
  id: string;
  name: string;
  displayName: string;
  type: string;
  isPrimaryKey: boolean;
  isNullable: boolean;
  isUnique: boolean;
  isVisible: boolean;
  semanticRole: 'id' | 'date' | 'metric' | 'dimension' | 'text' | string;
  displayFormat: 'default' | 'number' | 'currency' | 'percent' | 'date' | string;
}

export interface SchemaModelMeta {
  id: string;
  name: string;
  displayName: string;
  isVisible: boolean;
  fields: SchemaFieldMeta[];
}

export interface TableRelationMeta {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  isManual: boolean;
  confidence?: string;
}

export interface RelationSuggestionItem {
  fromTable: string;
  fromColumn: string;
  fromDisplayName: string;
  toTable: string;
  toColumn: string;
  toDisplayName: string;
  confidence: 'high' | 'medium';
  overlapRatio: number | null;
  sampledCount: number;
  reason: string;
  samplePreview?: {
    sourceValue: string;
    targetLabel: string;
  };
}

export interface DashboardSummary {
  id: string;
  name: string;
  description?: string | null;
  dataSourceId?: string | null;
  createdAt?: string;
  publishedPageCount?: number;
  draftPageCount?: number;
  assignmentCount?: number;
  reportCount?: number;
  rulesetRuleCount?: number;
  dataSource?: {
    id: string;
    name: string;
    host?: string;
    port?: number;
    database: string;
    domainHint?: string | null;
  } | null;
  connection?: {
    host: string;
    port: number;
    database: string;
  } | null;
}

export interface DataSourceSummary {
  id: string;
  name: string;
  description?: string | null;
  host: string;
  port: number;
  username: string;
  database: string;
  sslEnabled: boolean;
  domainHint?: string | null;
  currencySymbol?: string;
  aiExternalConsent?: boolean;
  lastSyncedAt?: string | null;
  rulesetRuleCount?: number;
  dashboards?: DashboardSummary[];
  _count?: {
    models: number;
    relations: number;
    dashboards: number;
  };
}

export interface DataSourceDetail extends DataSourceSummary {
  models: SchemaModelMeta[];
  relations: TableRelationMeta[];
}

export interface AuditLogEntry {
  id: string;
  action: string;
  details: string;
  ipAddress?: string | null;
  createdAt: string;
  user?: {
    email: string;
    globalRole: string;
  } | null;
}

export interface AuditLogsResponse {
  data: AuditLogEntry[];
  totalCount: number;
  actions?: string[];
}

export interface AdminUserSummary {
  id: string;
  email: string;
  globalRole: string;
  createdAt: string;
}
