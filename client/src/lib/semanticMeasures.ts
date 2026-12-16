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

export type SemanticLifecycleStatus = 'draft' | 'reviewed' | 'approved' | 'rejected';

export interface TableClassificationItem {
  table: string;
  role: 'fact' | 'dimension' | 'bridge' | 'lookup' | 'audit';
  grainDescription: string;
  candidateGrainKeys: string[];
  dateField?: string;
  dateRole?: string;
  currencyField?: string;
  qualityNotes?: string;
}

export interface SemanticProfileSummary {
  domain: string;
  confidence: number;
  domainSummary: string;
  assumptions: string[];
  tableClassifications: TableClassificationItem[];
  relationshipNotes: Array<{
    fromTable: string;
    fromColumn: string;
    toTable: string;
    toColumn: string;
    cardinality: string;
    note: string;
  }>;
}

export interface SemanticProfile {
  id: string;
  dataSourceId: string;
  domain: string;
  confidence: number;
  source: string;
  fiscalStartMonth: number;
  summaryJson: SemanticProfileSummary;
  updatedAt: string;
}

export interface SemanticMeasureDraft {
  id: string;
  name: string;
  status: SemanticLifecycleStatus;
  source: string;
  definition: MeasureDefinition;
  purpose: string;
  assumptions?: string | null;
  confidence?: number | null;
  observedValue?: string | null;
  expectedValue?: string | null;
  evidence?: string | null;
  approvedRevisionId?: string | null;
  updatedAt: string;
}

export interface HierarchyStep {
  table: string;
  field: string;
  label: string;
}

export interface SemanticDimension {
  id: string;
  name: string;
  description: string;
  role: 'categorical' | 'time' | 'hierarchy' | 'geo' | 'currency';
  table: string;
  field: string;
  hierarchyJson?: HierarchyStep[] | null;
  fiscalStartMonth: number;
  status: SemanticLifecycleStatus;
  source: string;
  assumptions?: string | null;
  updatedAt: string;
}

export interface SemanticCatalogResponse {
  dataSourceId: string;
  aiExternalConsent: boolean;
  currencySymbol: string;
  profile: SemanticProfile | null;
  measures: SemanticMeasureDraft[];
  dimensions: SemanticDimension[];
  discoveryMeta?: {
    sourceUsed: string;
    llmCached: boolean;
    rejectedCount: number;
    rejectionReasons: string[];
    aiNote?: string;
  };
}

export const measureListKey = (dashboardId: string) => ['measure-revisions', dashboardId];
export const semanticCatalogKey = (dashboardId: string) => ['semantic-catalog', dashboardId];

export function loadMeasureRevisions(dashboardId: string, signal?: AbortSignal) {
  return api.get<MeasureRevision[]>(`/analytics-model/${dashboardId}/measures`, { signal }).then(response => response.data);
}

export function loadSemanticCatalog(dashboardId: string, signal?: AbortSignal) {
  return api.get<SemanticCatalogResponse>(`/analytics-model/${dashboardId}/semantic`, { signal }).then(res => res.data);
}

export function discoverSemanticModel(dashboardId: string, useAi = true) {
  return api.post<SemanticCatalogResponse>(`/analytics-model/${dashboardId}/semantic/discover`, { useAi }).then(res => res.data);
}

export function updateFiscalCalendar(dashboardId: string, fiscalStartMonth: number) {
  return api.put<SemanticProfile>(`/analytics-model/${dashboardId}/semantic/fiscal`, { fiscalStartMonth }).then(res => res.data);
}

export function previewMeasureDraftValue(dashboardId: string, draftId: string) {
  return api.post<{ draft: SemanticMeasureDraft; observedValue: string | null }>(`/analytics-model/${dashboardId}/semantic/measures/drafts/${draftId}/preview`).then(res => res.data);
}

export function reviewMeasureDraftStatus(
  dashboardId: string,
  draftId: string,
  payload: { status: 'draft' | 'reviewed' | 'rejected'; purpose?: string; assumptions?: string }
) {
  return api.put<SemanticMeasureDraft>(`/analytics-model/${dashboardId}/semantic/measures/drafts/${draftId}/review`, payload).then(res => res.data);
}

export function approveMeasureDraft(
  dashboardId: string,
  draftId: string,
  payload: { expected: string | null; evidence: string }
) {
  return api.post<{ draft: SemanticMeasureDraft; revision: MeasureRevision }>(`/analytics-model/${dashboardId}/semantic/measures/drafts/${draftId}/approve`, payload).then(res => res.data);
}

export function createSemanticDimension(
  dashboardId: string,
  payload: {
    name: string;
    description: string;
    role: 'categorical' | 'time' | 'hierarchy' | 'geo' | 'currency';
    table: string;
    field: string;
    hierarchy?: HierarchyStep[];
    fiscalStartMonth?: number;
    assumptions?: string;
    status?: SemanticLifecycleStatus;
  }
) {
  return api.post<SemanticDimension>(`/analytics-model/${dashboardId}/semantic/dimensions`, payload).then(res => res.data);
}

export function updateSemanticDimensionStatus(
  dashboardId: string,
  dimensionId: string,
  payload: { status: SemanticLifecycleStatus; fiscalStartMonth?: number }
) {
  return api.put<SemanticDimension>(`/analytics-model/${dashboardId}/semantic/dimensions/${dimensionId}/status`, payload).then(res => res.data);
}

export type RecommendationKind = 'kpi' | 'chart' | 'report' | 'filter';
export type RecommendationStatus = 'pending' | 'accepted' | 'rejected' | 'applied';

export interface DashboardRecommendationItem {
  id: string;
  dashboardId: string;
  kind: RecommendationKind;
  status: RecommendationStatus;
  source: string;
  pageName: string;
  title: string;
  purpose: string;
  calculation: string;
  assumptions?: string | null;
  confidence: number;
  specJson: Record<string, unknown>;
  validationStatus: 'unverified' | 'passed' | 'failed';
  validationNote?: string | null;
  updatedAt: string;
}

export interface WorkflowReadiness {
  connect: boolean;
  discover: boolean;
  profile: boolean;
  aiSuggestions: boolean;
  semanticReview: boolean;
  generate: boolean;
  validate: boolean;
  publish: boolean;
  hasDraftPages: boolean;
  draftPageCount: number;
  publishedPageCount: number;
  acceptedCount: number;
  pendingCount: number;
}

export interface RecommendationsWorkflowResponse {
  dashboardId: string;
  aiExternalConsent: boolean;
  currencySymbol: string;
  domain: string;
  domainConfidence: number | null;
  workflow: WorkflowReadiness;
  recommendations: DashboardRecommendationItem[];
  meta?: {
    sourceUsed: string;
    isExplorationMode: boolean;
    rejectedCount: number;
    rejectionReasons: string[];
    aiNote?: string;
  };
}

export const recommendationsKey = (dashboardId: string) => ['dashboard-recommendations', dashboardId];

export function loadRecommendationsWorkflow(dashboardId: string, signal?: AbortSignal) {
  return api.get<RecommendationsWorkflowResponse>(`/analytics-model/${dashboardId}/recommendations`, { signal }).then(r => r.data);
}

export function generateDashboardRecommendations(dashboardId: string, useAi = true) {
  return api.post<RecommendationsWorkflowResponse>(`/analytics-model/${dashboardId}/recommendations/generate`, { useAi }).then(r => r.data);
}

export function bulkUpdateRecommendationStatus(
  dashboardId: string,
  payload: { status: 'pending' | 'accepted' | 'rejected'; fromStatus?: 'pending' | 'accepted' | 'rejected' }
) {
  return api.post<{ updatedCount: number }>(`/analytics-model/${dashboardId}/recommendations/bulk-status`, payload).then(r => r.data);
}

export function updateDashboardRecommendation(
  dashboardId: string,
  recId: string,
  payload: {
    status?: 'pending' | 'accepted' | 'rejected';
    title?: string;
    pageName?: string;
    purpose?: string;
    assumptions?: string;
    specJson?: unknown;
  }
) {
  return api.put<DashboardRecommendationItem>(`/analytics-model/${dashboardId}/recommendations/${recId}`, payload).then(r => r.data);
}

export function validateDashboardRecommendations(dashboardId: string, recIds?: string[]) {
  return api.post<{
    passedCount: number;
    failedCount: number;
    results: Array<{ id: string; title: string; validationStatus: 'passed' | 'failed'; validationNote: string }>;
  }>(`/analytics-model/${dashboardId}/recommendations/validate`, recIds ? { recIds } : {}).then(r => r.data);
}

export function generateDraftFromRecs(dashboardId: string) {
  return api.post<{ pagesCreated: number; widgetsCreated: number; reportsCreated: number }>(`/analytics-model/${dashboardId}/recommendations/generate-draft`).then(r => r.data);
}

export function publishDashboardDraft(dashboardId: string, replacePublished = true) {
  return api.post<{ pagesPublished: number; revisionId: string | null }>(`/analytics-model/${dashboardId}/recommendations/publish`, { replacePublished }).then(r => r.data);
}

export function discardDashboardDraft(dashboardId: string) {
  return api.delete<{ discardedPages: number }>(`/analytics-model/${dashboardId}/recommendations/draft`).then(r => r.data);
}

export interface ActiveFilterRule {
  id?: string;
  table: string;
  field: string;
  operator: 'equals' | 'notEquals' | 'isNull' | 'isNotNull' | 'in';
  value?: string | number | boolean | Array<string | number>;
  exemptWhenJoinedFrom?: string[];
  note?: string;
}

export interface CanonicalColumnRule {
  table: string;
  field: string;
  preferredOver?: string;
  role?: 'price' | 'name' | 'date' | 'grain' | 'other';
  note?: string;
}

export interface HiddenColumnRule {
  table: string;
  field: string;
  reason?: string;
}

export interface RequiredGroupByRule {
  table: string;
  field: string;
  whenMetricField?: string;
  note?: string;
}

export interface EnumMappingRule {
  table: string;
  field: string;
  alias: string;
  exactValue: string;
  note?: string;
}

export interface ExistsRule {
  table: string;
  targetTable: string;
  fromColumn: string;
  toColumn: string;
  conditions: Array<{
    field: string;
    operator: 'equals' | 'notEquals' | 'isNull' | 'isNotNull' | 'in';
    value?: string | number | boolean | Array<string | number>;
  }>;
  exemptWhenJoinedFrom?: string[];
  note?: string;
}

export interface DataSourceRuleset {
  activeFilters: ActiveFilterRule[];
  canonicalColumns: CanonicalColumnRule[];
  hiddenColumns: HiddenColumnRule[];
  requiredGroupBy: RequiredGroupByRule[];
  enumMappings: EnumMappingRule[];
  existsRules?: ExistsRule[];
}

export interface DataSourceRulesetPayload {
  dataSourceId: string;
  name: string;
  database: string;
  domainHint: string | null;
  currencySymbol: string;
  aiExternalConsent: boolean;
  domainContext: string;
  ruleset: DataSourceRuleset;
  models: Array<{
    name: string;
    displayName: string;
    fields: Array<{ name: string; type: string; isVisible: boolean; semanticRole: string }>;
  }>;
  dashboards: Array<{ id: string; name: string; updatedAt: string }>;
  hiddenFieldsUpdated?: number;
}

export interface RecalibrateOptions {
  applyHiddenColumns?: boolean;
  updateSavedAssets?: boolean;
  refreshSemantics?: boolean;
  regenerateRecommendations?: boolean;
  generateDraft?: boolean;
  useAi?: boolean;
  dashboardIds?: string[];
}

export interface RecalibrateDashboardResult {
  dashboardId: string;
  dashboardName: string;
  revisionId: string | null;
  hiddenFieldsUpdated: number;
  widgetsScanned: number;
  widgetsUpdated: number;
  widgetsValidated: number;
  widgetsFailed: Array<{ widgetId: string; title: string; error: string }>;
  reportsScanned: number;
  reportsUpdated: number;
  reportsFailed: Array<{ reportId: string; name: string; error: string }>;
  skippedSqlAssets: number;
  semanticRefreshed: boolean;
  recommendationsCount?: number;
  draftGenerated?: { pagesCreated: number; widgetsCreated: number; reportsCreated: number };
}

export const rulesetQueryKey = (scope: 'dashboard' | 'dataSource', id: string) => ['ruleset', scope, id];

function rulesetBasePath(scope: 'dashboard' | 'dataSource', id: string) {
  return scope === 'dashboard' ? `/analytics-model/${id}` : `/data-sources/${id}`;
}

export function loadDataSourceRuleset(scope: 'dashboard' | 'dataSource', id: string, signal?: AbortSignal) {
  return api.get<DataSourceRulesetPayload>(`${rulesetBasePath(scope, id)}/ruleset`, { signal }).then(r => r.data);
}

export function saveDataSourceRulesetApi(
  scope: 'dashboard' | 'dataSource',
  id: string,
  payload: { domainContext: string | null; ruleset: DataSourceRuleset; applyHiddenColumns?: boolean }
) {
  return api.put<DataSourceRulesetPayload>(`${rulesetBasePath(scope, id)}/ruleset`, payload).then(r => r.data);
}

export function suggestDataSourceRulesetApi(scope: 'dashboard' | 'dataSource', id: string) {
  return api
    .post<{ ruleset: DataSourceRuleset; suggestedDomainContext: string; notes: string[] }>(
      `${rulesetBasePath(scope, id)}/ruleset/suggest`
    )
    .then(r => r.data);
}

export function parseRulesetTextApi(scope: 'dashboard' | 'dataSource', id: string, rawText: string) {
  return api
    .post<{ domainContext: string; ruleset: DataSourceRuleset; summary: string[] }>(
      `${rulesetBasePath(scope, id)}/ruleset/parse-text`,
      { rawText }
    )
    .then(r => r.data);
}

export function recalibrateDashboardsApi(
  scope: 'dashboard' | 'dataSource',
  id: string,
  options: RecalibrateOptions
) {
  if (scope === 'dashboard') {
    return api
      .post<RecalibrateDashboardResult>(`/analytics-model/${id}/recalibrate`, options)
      .then(r => ({ results: [r.data] }));
  }
  return api
    .post<{ dataSourceId: string; results: RecalibrateDashboardResult[] }>(`/data-sources/${id}/recalibrate`, options)
    .then(r => r.data);
}

export interface MeasuresAssistantPlan {
  summary: string;
  nextSteps: Array<{ title: string; detail: string; section: 'rulesets' | 'semantic' | 'publish' }>;
  rulesetPatch: DataSourceRuleset;
  domainContextNote?: string;
  measureDrafts: Array<{
    name: string;
    table: string;
    field: string;
    function: MeasureDefinition['function'];
    denominator?: string;
    dateField?: string;
    dateRole?: string;
    grainKeys?: string[];
    currencyCode?: string;
    filters: Array<{ field: string; operator?: string; value?: string | number | boolean }>;
    description: string;
    purpose: string;
  }>;
  dimensions: Array<{
    name: string;
    description: string;
    role: 'categorical' | 'time' | 'hierarchy' | 'geo' | 'currency';
    table: string;
    field: string;
    fiscalStartMonth?: number;
  }>;
  recommendedFiscalStartMonth?: number;
  recommendRecalibrate: boolean;
}

export interface MeasuresAssistantProposalResponse {
  plan: MeasuresAssistantPlan;
  providerUsed: string;
  aiExternalConsent: boolean;
  llmCached?: boolean;
  fallbackReason?: string;
  rejectedItems: string[];
}

export function proposeMeasuresAssistantApi(dashboardId: string, instruction?: string) {
  return api
    .post<MeasuresAssistantProposalResponse>(
      `/analytics-model/${dashboardId}/measures/assistant`,
      instruction?.trim() ? { instruction: instruction.trim() } : {}
    )
    .then(r => r.data);
}

export function applyMeasuresAssistantApi(
  dashboardId: string,
  payload: {
    applyRuleset: boolean;
    applyHiddenColumns: boolean;
    applyMeasureDrafts: boolean;
    applyDimensions: boolean;
    runRecalibrate: boolean;
    plan: MeasuresAssistantPlan;
  }
) {
  return api
    .post<{
      rulesetSaved: boolean;
      hiddenFieldsUpdated: number;
      draftsSaved: number;
      dimensionsSaved: number;
      recalibration?: RecalibrateDashboardResult;
    }>(`/analytics-model/${dashboardId}/measures/assistant/apply`, payload)
    .then(r => r.data);
}
