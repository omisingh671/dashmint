'use client';

import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, ChevronDown, ChevronRight, Loader2, Zap } from 'lucide-react';
import api from '@/lib/api';
import { getApiErrorMessage, type SchemaModelMeta } from '@/lib/types';
import {
  discoverSemanticModel,
  loadDataSourceRuleset,
  loadMeasureRevisions,
  measureListKey,
  recalibrateDashboardsApi,
  recommendationsKey,
  rulesetQueryKey,
  saveDataSourceRulesetApi,
  semanticCatalogKey,
  suggestDataSourceRulesetApi,
  type DataSourceRuleset,
  type MeasureDefinition,
  type MeasureRevision
} from '@/lib/semanticMeasures';
import { snapshotLabel } from '@/lib/biTypes';
import SemanticModelPanel from './SemanticModelPanel';
import RulesetManagerPanel from '@/components/RulesetManagerPanel';
import MeasuresAssistantBar from '@/components/MeasuresAssistantBar';
import { useDashboardConfig } from '../DashboardConfigContext';

interface TableProfile {
  sampled: number;
  method: string;
  rowLimit: number;
  columnLimit: number;
  columns: Array<{ field: string; label: string; nulls: number; distinct: number; min?: string; max?: string; invalidDates?: number }>;
}

interface DataSourceQualitySummary {
  database: string;
  scannedAt: string;
  cached: boolean;
  tableCount: number;
  profiledTableCount: number;
  relationCheckCount: number;
  findings: Array<{ severity: 'info' | 'warning'; table?: string; title: string; detail: string }>;
  tables: Array<{
    name: string;
    displayName: string;
    totalRows: number;
    activeRows: number;
    softDeletedRows: number;
    softDeleteField: string | null;
    freshnessAt: string | null;
    highNullColumns: Array<{ field: string; label: string; nullPercent: number }>;
    zeroDateColumns: Array<{ field: string; label: string; count: number }>;
    statusBreakdown: Array<{ value: string; count: number }>;
  }>;
  orphanRelations: Array<{
    fromTable: string;
    fromColumn: string;
    toTable: string;
    toColumn: string;
    orphanCount: number;
    sampledCount: number;
  }>;
}

const inputClass = 'mt-1 block w-full rounded-lg border border-card-border bg-card-bg px-3 py-2 text-sm';
const actionClass = 'min-h-8 rounded-lg bg-accent px-3 py-1.5 text-sm font-bold text-on-accent disabled:opacity-50';

export default function MeasuresTab({ dashboardId, models }: { dashboardId: string; models: SchemaModelMeta[] }) {
  const cache = useQueryClient();
  const { setDirtyState } = useDashboardConfig();
  const handleRulesetDirty = useCallback(
    (dirty: boolean, reset: () => void) => setDirtyState('rulesets', dirty, reset),
    [setDirtyState]
  );
  const visibleModels = models.filter(model => model.isVisible);
  const [activeStep, setActiveStep] = useState<'rulesets' | 'semantic' | 'publish'>('rulesets');
  const [showProfileSampler, setShowProfileSampler] = useState(false);
  const [showManualMeasureForm, setShowManualMeasureForm] = useState(false);
  const [selectedTable, setTable] = useState('');
  const [rolling, setRolling] = useState(false);
  const [authoringError, setAuthoringError] = useState('');
  const [pipelineStep, setPipelineStep] = useState('');
  const [pipelineResult, setPipelineResult] = useState('');
  const [pipelineError, setPipelineError] = useState('');
  const model = visibleModels.find(item => item.name === selectedTable) ?? visibleModels[0];
  const table = model?.name ?? '';
  const fields = (model?.fields ?? []).filter(field => field.isVisible);
  const measures = useQuery({ queryKey: measureListKey(dashboardId), queryFn: ({ signal }) => loadMeasureRevisions(dashboardId, signal), retry: false });
  const qualitySummary = useMutation({
    mutationFn: (refresh: boolean) =>
      api.get<DataSourceQualitySummary>(`/analytics-model/${dashboardId}/quality-summary`, { params: refresh ? { refresh: 'true' } : undefined }).then(res => res.data)
  });
  const profile = useMutation({ mutationFn: (name: string) => api.get<TableProfile>(`/analytics-model/${dashboardId}/profile`, { params: { table: name } }).then(res => res.data) });
  const publish = useMutation({
    mutationFn: (payload: { name: string; definition: MeasureDefinition; expected: string | null; evidence: string }) =>
      api.post<MeasureRevision>(`/analytics-model/${dashboardId}/measures`, payload),
    onSuccess: () => cache.invalidateQueries({ queryKey: measureListKey(dashboardId) })
  });
  const createReport = useMutation({
    mutationFn: ({ measure, daily }: { measure: MeasureRevision; daily?: boolean }) => api.post('/reports', { dashboardId,
      name: daily ? `${measure.name} daily trend` : measure.name, description: measure.definition.description, baseTable: measure.definition.table,
      columnsJson: [
        ...(daily && measure.definition.dateField ? [{ table: measure.definition.table, field: measure.definition.dateField }] : []),
        { table: measure.definition.table, field: measure.definition.field,
          function: measure.definition.function === 'SUM_RATIO' ? 'SUM' : measure.definition.function, measureRevisionId: measure.id }
      ] }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['reports', dashboardId] })
  });
  const runTechnicalPipeline = useMutation({
    mutationFn: async () => {
      setPipelineError('');
      setPipelineResult('');
      setPipelineStep('1/4 Auto-detecting & saving cleaning rules...');
      const [currentPayload, suggested] = await Promise.all([
        loadDataSourceRuleset('dashboard', dashboardId),
        suggestDataSourceRulesetApi('dashboard', dashboardId)
      ]);
      const dedupe = <T,>(items: T[], keyFn: (item: T) => string) => {
        const map = new Map<string, T>();
        for (const item of items) map.set(keyFn(item), item);
        return [...map.values()];
      };
      const cur = currentPayload.ruleset;
      const inc = suggested.ruleset;
      const mergedRuleset: DataSourceRuleset = {
        activeFilters: dedupe([...cur.activeFilters, ...inc.activeFilters], r => `${r.table}.${r.field}:${r.operator}:${JSON.stringify(r.value ?? null)}`),
        canonicalColumns: dedupe([...cur.canonicalColumns, ...inc.canonicalColumns], c => `${c.table}.${c.field}:${c.preferredOver ?? ''}`),
        hiddenColumns: dedupe([...cur.hiddenColumns, ...inc.hiddenColumns], h => `${h.table}.${h.field}`),
        requiredGroupBy: dedupe([...cur.requiredGroupBy, ...inc.requiredGroupBy], g => `${g.table}.${g.field}:${g.whenMetricField ?? ''}`),
        enumMappings: dedupe([...cur.enumMappings, ...inc.enumMappings], e => `${e.table}.${e.field}:${e.exactValue}:${e.alias}`),
        existsRules: dedupe([...(cur.existsRules ?? []), ...(inc.existsRules ?? [])], ex => `${ex.table}->${ex.targetTable}`)
      };
      const savedRules = await saveDataSourceRulesetApi('dashboard', dashboardId, {
        domainContext: (currentPayload.domainContext || suggested.suggestedDomainContext || '').trim() || null,
        ruleset: mergedRuleset,
        applyHiddenColumns: true
      });

      setPipelineStep('2/4 Running database quality scan...');
      const qualityRes = await api
        .get<DataSourceQualitySummary>(`/analytics-model/${dashboardId}/quality-summary`, { params: { refresh: 'true' } })
        .then(r => r.data);

      setPipelineStep('3/4 Refreshing semantic KPIs & dimensions...');
      const semantic = await discoverSemanticModel(dashboardId, true);
      cache.setQueryData(semanticCatalogKey(dashboardId), semantic);

      setPipelineStep('4/4 Recalibrating saved widgets & AI recommendations...');
      const recalibrated = await recalibrateDashboardsApi('dashboard', dashboardId, {
        applyHiddenColumns: true,
        updateSavedAssets: true,
        refreshSemantics: false,
        regenerateRecommendations: true,
        generateDraft: false,
        useAi: true
      });
      return { savedRules, qualityRes, semantic, recalibrated };
    },
    onSuccess: ({ savedRules, qualityRes, semantic, recalibrated }) => {
      setPipelineStep('');
      cache.invalidateQueries({ queryKey: rulesetQueryKey('dashboard', dashboardId) });
      cache.invalidateQueries({ queryKey: semanticCatalogKey(dashboardId) });
      cache.invalidateQueries({ queryKey: recommendationsKey(dashboardId) });
      cache.invalidateQueries({ queryKey: measureListKey(dashboardId) });
      cache.invalidateQueries({ queryKey: ['dashboard', dashboardId] });
      cache.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      cache.invalidateQueries({ queryKey: ['reports', dashboardId] });
      const rec = recalibrated.results[0];
      setPipelineResult(
        `Pipeline complete: ${savedRules.ruleset.activeFilters.length} rules saved · ${qualityRes.profiledTableCount} tables scanned · ${semantic.measures.length} candidate KPIs · ${rec ? `${rec.widgetsValidated}/${rec.widgetsScanned} widgets valid` : 'recalibrated'}.`
      );
    },
    onError: err => {
      setPipelineStep('');
      setPipelineError(getApiErrorMessage(err, 'Technical pipeline failed.'));
    }
  });

  const tableProfile = profile.variables === table ? profile.data : undefined;

  return (
    <div className="space-y-5">
      <MeasuresAssistantBar dashboardId={dashboardId} onSelectStep={setActiveStep} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Measures and profiling steps"
          className="inline-flex flex-wrap items-center gap-1.5 rounded-2xl border border-card-border bg-card-bg p-1.5 shadow-xs"
        >
          {[
            { id: 'rulesets' as const, label: '1. Data Cleaning & Health' },
            { id: 'semantic' as const, label: '2. Suggested KPIs & Dimensions' },
            { id: 'publish' as const, label: `3. Approved KPIs (${measures.data?.length ?? 0})` }
          ].map(step => {
            const isCurrent = activeStep === step.id;
            return (
              <button
                key={step.id}
                role="tab"
                type="button"
                aria-selected={isCurrent}
                onClick={() => setActiveStep(step.id)}
                className={`rounded-xl px-4 py-2 text-xs font-bold transition-all cursor-pointer ${
                  isCurrent
                    ? 'bg-accent text-on-accent shadow-xs'
                    : 'text-text-muted hover:bg-surface-subtle hover:text-text-main'
                }`}
              >
                {step.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={!visibleModels.length || runTechnicalPipeline.isPending}
          onClick={() => runTechnicalPipeline.mutate()}
          title="Runs Auto-Detect -> Save Ruleset -> Quality Scan -> Semantic Discovery -> Recalibrate in one click"
          className="inline-flex items-center gap-1.5 rounded-xl border border-accent-line bg-accent-soft px-3.5 py-2 text-xs font-bold text-accent-ink hover:bg-accent-subtle cursor-pointer disabled:opacity-50"
        >
          {runTechnicalPipeline.isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Zap className="h-3.5 w-3.5" />
          )}
          {runTechnicalPipeline.isPending ? pipelineStep || 'Running Pipeline...' : 'Run Full Technical Pipeline'}
        </button>
      </div>

      {pipelineResult && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-success-line bg-success-soft px-3.5 py-2.5 text-xs font-semibold text-success-ink">
          <Check className="h-4 w-4 shrink-0" />
          <span>{pipelineResult}</span>
        </div>
      )}
      {pipelineError && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2.5 text-xs font-semibold text-danger-ink">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{pipelineError}</span>
        </div>
      )}

      {activeStep === 'rulesets' && (
        <div className="space-y-5">
          <RulesetManagerPanel scope="dashboard" targetId={dashboardId} onDirtyChange={handleRulesetDirty} />

          <section className="space-y-3 rounded-2xl border border-card-border bg-card-bg p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-bold text-text-main">Database quality summary</h2>
                <p className="text-sm text-text-muted">Bounded health check across visible tables and relationships: soft-deletes, sparse columns, zero dates, freshness, and orphan links.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={actionClass} disabled={!visibleModels.length || qualitySummary.isPending}
                  onClick={() => qualitySummary.mutate(Boolean(qualitySummary.data))}>
                  {qualitySummary.isPending ? 'Scanning...' : qualitySummary.data ? 'Refresh quality scan' : 'Run full quality scan'}
                </button>
              </div>
            </div>
            {qualitySummary.isError && <p role="alert" className="text-sm text-danger-ink">{getApiErrorMessage(qualitySummary.error, 'The database quality summary could not be loaded.')}</p>}
            {qualitySummary.data && (
              <div className="space-y-4">
                <p role="status" className="text-xs text-text-muted">
                  Profiled {qualitySummary.data.profiledTableCount} of {qualitySummary.data.tableCount} visible tables and {qualitySummary.data.relationCheckCount} relationships on {qualitySummary.data.database}
                  {qualitySummary.data.cached ? ' (cached)' : ''}.
                </p>
                {qualitySummary.data.findings.length > 0 ? (
                  <ul className="space-y-2">
                    {qualitySummary.data.findings.map((finding, idx) => (
                      <li key={idx} className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                        finding.severity === 'warning'
                          ? 'border-warning-line bg-warning-soft text-warning-ink'
                          : 'border-card-border bg-surface-subtle text-text-main'
                      }`}>
                        <p className="font-bold">{finding.title}</p>
                        <p className="mt-0.5 opacity-90">{finding.detail}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-success-ink">No soft-delete discrepancies, zero dates, sparse dimensions, or orphan links detected in sampled tables.</p>
                )}
                {qualitySummary.data.tables.length > 0 && (
                  <div className="overflow-auto">
                    <table className="w-full text-left text-xs">
                      <caption className="sr-only">Table health summary for {qualitySummary.data.database}</caption>
                      <thead>
                        <tr className="text-text-muted">
                          {['Table', 'Active / Total', 'Soft-deleted', 'Latest record', 'Status breakdown', 'Warnings'].map(label => (
                            <th key={label} scope="col" className="p-2 font-semibold">{label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {qualitySummary.data.tables.map(item => (
                          <tr key={item.name} className="border-t border-card-border">
                            <th scope="row" className="p-2 font-semibold text-text-main">{item.displayName}</th>
                            <td className="p-2 tabular-nums">{item.activeRows.toLocaleString()} / {item.totalRows.toLocaleString()}</td>
                            <td className="p-2 tabular-nums">{item.softDeletedRows > 0 ? `${item.softDeletedRows.toLocaleString()} (${item.softDeleteField})` : '—'}</td>
                            <td className="p-2 font-mono">{item.freshnessAt ? item.freshnessAt.slice(0, 19) : '—'}</td>
                            <td className="p-2">{item.statusBreakdown.length > 0 ? item.statusBreakdown.map(s => `${s.value}: ${s.count.toLocaleString()}`).join(', ') : '—'}</td>
                            <td className="p-2">{item.highNullColumns.length + item.zeroDateColumns.length > 0 ? `${item.highNullColumns.length} sparse, ${item.zeroDateColumns.length} zero-date` : 'Healthy'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {activeStep === 'semantic' && (
        <SemanticModelPanel dashboardId={dashboardId} models={visibleModels} />
      )}

      {activeStep === 'publish' && (
        <div className="space-y-5">
          <section className="space-y-3 rounded-2xl border border-card-border bg-card-bg p-5">
            <h2 className="font-bold text-text-main">Published measures</h2>
            {measures.isError && <p role="alert" className="text-sm text-danger-ink">Measure revisions could not be loaded.</p>}
            {measures.data?.length === 0 && <p className="text-sm text-text-muted">No measures have been published for this source yet. Approve a draft in Step 2 or open the manual measure form below.</p>}
            <ul className="divide-y divide-card-border">
              {measures.data?.map(measure => <li key={measure.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div><p className="font-semibold">{measure.name} · v{measure.revision}</p>
                  <p className="text-sm text-text-muted">{measure.definition.description}</p>
                  {measure.definition.grainKeys && <p className="text-xs text-text-muted">Fact grain · {measure.definition.grainKeys.join(', ')}</p>}
                  {measure.definition.dateRole && <p className="text-xs text-text-muted">{measure.definition.dateRole} · {measure.definition.dateField}</p>}
                  {measure.evidence.snapshot && <p className="text-xs text-text-muted">{snapshotLabel(measure.evidence.snapshot)}</p>}
                  <p className="text-xs text-text-muted">Expected {measure.evidence.expected ?? 'NULL'} · {measure.evidence.reference}</p></div>
                <div className="flex flex-wrap gap-2">
                  <button className={actionClass} type="button" disabled={createReport.isPending} onClick={() => createReport.mutate({ measure })}>
                    Create report<span className="sr-only"> for {measure.name} version {measure.revision}</span>
                  </button>
                  {measure.definition.rollingSnapshot && <button className={actionClass} type="button" disabled={createReport.isPending}
                    onClick={() => createReport.mutate({ measure, daily: true })}>Create daily trend report</button>}
                </div>
              </li>)}
            </ul>
            {createReport.isError && <p role="alert">{getApiErrorMessage(createReport.error, 'Could not create the report.')}</p>}
            <p role="status" className="text-sm text-text-muted">{createReport.isSuccess && 'The linked report is available in Reports.'}</p>
          </section>

          <section className="rounded-2xl border border-card-border bg-card-bg p-5">
            <button
              type="button"
              onClick={() => setShowManualMeasureForm(v => !v)}
              className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
            >
              <div>
                <h2 className="font-bold text-text-main">Publish a reviewed measure manually</h2>
                <p className="text-xs text-text-muted">Advanced form for custom rolling snapshots, compound grain keys, and reconciled KPIs.</p>
              </div>
              {showManualMeasureForm ? <ChevronDown className="h-4 w-4 text-text-muted" /> : <ChevronRight className="h-4 w-4 text-text-muted" />}
            </button>

            {showManualMeasureForm && (
              <div className="mt-4 space-y-3 border-t border-card-border pt-4">
                <p className="text-sm text-text-muted">Reconcile one result from {model?.displayName ?? 'the selected table'} against independent evidence. A revision keeps its original definition when a new one is published.</p>
                <form key={table} className="grid gap-3 text-sm text-text-main sm:grid-cols-2" onSubmit={event => {
                  event.preventDefault();
                  const values = new FormData(event.currentTarget);
                  const get = (name: string) => String(values.get(name) ?? '').trim();
                  const grainKeys = values.getAll('grainKey').map(String);
                  let filterPaths: MeasureDefinition['filterPaths'];
                  setAuthoringError('');
                  try {
                    const paths: unknown = JSON.parse(get('filterPaths') || '[]');
                    if (!Array.isArray(paths)) throw new Error();
                    filterPaths = paths.length ? paths : undefined;
                  } catch {
                    setAuthoringError('Enter relationship filter paths as a JSON array.');
                    return;
                  }
                  publish.mutate({ name: get('name'), expected: get('expected').toUpperCase() === 'NULL' ? null : get('expected'), evidence: get('evidence'),
                    definition: { table, field: get('field'), function: rolling ? 'SUM' : get('aggregation') as MeasureDefinition['function'],
                      description: get('description'), dateField: get('dateField') || undefined, currencyCode: get('currency').toUpperCase() || undefined,
                      dateRole: get('dateRole') || undefined, grainKeys: grainKeys.length ? grainKeys : undefined, filterPaths,
                      denominator: get('denominator') || undefined, snapshotDate: get('snapshotDate') || undefined,
                      rollingSnapshot: rolling ? {
                        asOfDate: get('asOfDate'), entityKeys: values.getAll('entityKey').map(String),
                        tieBreaker: get('tieBreaker'), policy: get('snapshotPolicy') === 'sameDay' ? 'sameDay' : 'carryForward'
                      } : undefined,
                      filters: get('condition') ? [{ field: get('condition'), value: get('value') }] : [] } });
                }}>
                  <label>Measure name<input className={inputClass} name="name" required maxLength={120} /></label>
                  <label>Business definition<input className={inputClass} name="description" required maxLength={500} /></label>
                  <label>Measure field<select name="field" className={inputClass} required>{fields.map(field => <option key={field.name} value={field.name}>{field.displayName}</option>)}</select></label>
                  {rolling ? <p className="self-end pb-2">Sum of the latest quantities</p> : <label>Aggregation<select name="aggregation" className={inputClass}>
                    <option value="COUNT_DISTINCT">Distinct count</option><option value="COUNT">Count non-NULL values</option><option value="SUM">Sum</option>
                    <option value="AVG">Average</option><option value="MIN">Minimum</option><option value="MAX">Maximum</option>
                    <option value="SUM_RATIO">Ratio of sums</option>
                  </select></label>}
                  {!rolling && <label>Ratio denominator<select name="denominator" className={inputClass}><option value="">No denominator</option>
                    {fields.map(field => <option key={field.name} value={field.name}>{field.displayName}</option>)}</select></label>}
                  <label>Business date<select className={inputClass} name="dateField" required={rolling}><option value="">Select a date field</option>
                    {fields.filter(field => /^(date|timestamp)/i.test(field.type)).map(field => <option key={field.name} value={field.name}>{field.displayName}</option>)}</select></label>
                  <label>Business date name (optional)<input className={inputClass} name="dateRole" placeholder="Payment date" maxLength={80} /></label>
                  <fieldset className="space-y-1.5 rounded-lg border border-card-border p-3">
                    <legend>Fact grain keys (optional)</legend>
                    <p className="text-xs text-text-muted">Choose the non-NULL columns that together form one unique source row.</p>
                    <div className="grid max-h-32 gap-1 overflow-auto">
                      {fields.filter(field => !field.isNullable).map(field => <label key={field.name} className="flex items-center gap-2">
                        <input type="checkbox" name="grainKey" value={field.name} />{field.displayName}
                      </label>)}
                    </div>
                  </fieldset>
                  <label>Reviewed filter paths (optional)
                    <textarea className={inputClass} name="filterPaths" rows={3} placeholder="[]" spellCheck={false} />
                    <span className="text-xs text-text-muted">Use a JSON array of widget filter path bindings to share approved routes across widgets.</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="rollingSnapshot" checked={rolling} onChange={event => setRolling(event.target.checked)} />
                    Rolling inventory snapshot
                  </label>
                  {rolling ? (
                    <fieldset className="grid gap-3 rounded-lg border border-card-border p-3 sm:col-span-2 sm:grid-cols-2">
                      <legend className="px-1 font-semibold">Snapshot rules</legend>
                      <label>Default as-of date<input className={inputClass} name="asOfDate" type="date" min="1000-01-01" max="9999-12-30" required /></label>
                      <label>Tie-break key<select className={inputClass} name="tieBreaker" required><option value="">Select a unique row key</option>
                        {fields.filter(field => !field.isNullable && (field.isUnique || (field.isPrimaryKey && model?.fields.filter(item => item.isPrimaryKey).length === 1)))
                          .map(field => <option key={field.name} value={field.name}>{field.displayName}</option>)}</select></label>
                      <fieldset className="space-y-1.5"><legend>Snapshot policy</legend>
                        <label className="flex items-center gap-2"><input type="radio" name="snapshotPolicy" value="carryForward" defaultChecked />Carry forward to the selected day</label>
                        <label className="flex items-center gap-2"><input type="radio" name="snapshotPolicy" value="sameDay" />Use readings from that day only</label>
                      </fieldset>
                      <fieldset className="space-y-1.5"><legend>Inventory entity keys</legend>
                        <p className="text-xs text-text-muted">Select the fields that identify one stock balance, such as SKU and warehouse.</p>
                        <div className="grid max-h-36 gap-1 overflow-auto">
                          {fields.filter(field => !field.isNullable).map(field => <label key={field.name} className="flex items-center gap-2">
                            <input type="checkbox" name="entityKey" value={field.name} />{field.displayName}
                          </label>)}
                        </div>
                      </fieldset>
                    </fieldset>
                  ) : <>
                    <label>Fixed snapshot date (optional)<input className={inputClass} name="snapshotDate" type="date" /></label>
                    <label>Currency code (optional)<input className={inputClass} name="currency" maxLength={3} /></label>
                  </>}
                  <label>Include rows where<select name="condition" className={inputClass}><option value="">No fixed condition</option>
                    {fields.map(field => <option key={field.name} value={field.name}>{field.displayName}</option>)}</select></label>
                  <label>Equals<input className={inputClass} name="value" maxLength={200} /></label>
                  <label>Independent expected value (or NULL)<input className={inputClass} name="expected" required maxLength={80} /></label>
                  <label>Evidence or reconciliation reference<input className={inputClass} name="evidence" required maxLength={1000} /></label>
                  <div><button className={actionClass} disabled={!fields.length || publish.isPending} type="submit">Verify and publish revision</button></div>
                </form>
                {(authoringError || publish.isError) && <p role="alert" className="text-sm text-danger-ink">{authoringError || getApiErrorMessage(publish.error, 'Could not publish the measure.')}</p>}
                <p role="status" className="text-sm text-text-muted">{publish.isSuccess && 'Measure revision matched the supplied value and was published.'}</p>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-card-border bg-card-bg p-5">
            <button
              type="button"
              onClick={() => setShowProfileSampler(v => !v)}
              className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
            >
              <div>
                <h2 className="font-bold text-text-main">Profile single source table</h2>
                <p className="text-xs text-text-muted">Inspect NULL counts, distinct counts, min/max, and zero dates on up to 1,000 rows of one table.</p>
              </div>
              {showProfileSampler ? <ChevronDown className="h-4 w-4 text-text-muted" /> : <ChevronRight className="h-4 w-4 text-text-muted" />}
            </button>

            {showProfileSampler && (
              <div className="mt-4 space-y-3 border-t border-card-border pt-4">
                <label className="block max-w-sm text-sm font-semibold text-text-main">
                  Source table
                  <select className={inputClass} value={table} onChange={event => setTable(event.target.value)}>
                    {visibleModels.map(item => <option key={item.name} value={item.name}>{item.displayName}</option>)}
                  </select>
                </label>
                <button type="button" className={actionClass} disabled={!table || profile.isPending} onClick={() => profile.mutate(table)}>Run bounded profile</button>
                <div role="status" className="text-sm text-text-muted">
                  {tableProfile && `${tableProfile.sampled} sampled rows in ${tableProfile.method}. Up to ${tableProfile.rowLimit} rows and ${tableProfile.columnLimit} visible columns.`}
                </div>
                {profile.isError && profile.variables === table && <p role="alert">{getApiErrorMessage(profile.error, 'The table could not be profiled.')}</p>}
                {tableProfile && (
                  <div className="overflow-auto">
                    <table className="w-full text-left text-sm">
                      <caption className="sr-only">Sample quality for {model?.displayName}</caption>
                      <thead><tr>{['Field', 'NULLs', 'Distinct', 'Min', 'Max', 'Zero dates'].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead>
                      <tbody>{tableProfile.columns.map(column => (
                        <tr key={column.field} className="border-t border-card-border">
                          <th scope="row" className="p-2 font-medium">{column.label}</th>
                          {[column.nulls, column.distinct, column.min, column.max, column.invalidDates].map((value, index) => <td className="p-2" key={index}>{value ?? '—'}</td>)}
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
