'use client';

import React, { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import api from '@/lib/api';
import {
  DataSourceDetail,
  SchemaModelMeta,
  RelationSuggestionItem,
  getApiErrorMessage
} from '@/lib/types';
import {
  ArrowLeft,
  Server,
  RefreshCw,
  Sparkles,
  Check,
  AlertCircle,
  Plus,
  ChevronDown,
  ChevronRight,
  Save,
  Layers,
  ArrowRight,
  ShieldCheck,
  Trash2
} from 'lucide-react';
import RulesetManagerPanel from '@/components/RulesetManagerPanel';

interface RestrictedSqlStatusResponse {
  configured: boolean;
  source: 'env' | 'database' | 'none';
  envLocked: boolean;
  username?: string;
  views: Record<string, string[]>;
}

export default function DataSourceDetailPage() {
  const params = useParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const dataSourceId = params.id as string;

  const [tab, setTab] = useState<'relations' | 'semantics' | 'rulesets' | 'sqlPolicy' | 'dashboards'>('relations');
  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerErr, setBannerErr] = useState('');
  const [sqlPolicyUser, setSqlPolicyUser] = useState('');
  const [sqlPolicyPass, setSqlPolicyPass] = useState('');
  const [sqlPolicyViewsText, setSqlPolicyViewsText] = useState('');
  const [driftReport, setDriftReport] = useState<{
    checkedAt: string;
    hasDrift: boolean;
    addedTables: string[];
    missingTables: string[];
    addedColumns: Array<{ table: string; field: string; type: string }>;
    missingColumns: Array<{ table: string; field: string }>;
    affectedWidgets: Array<{ widgetId: string; widgetTitle: string; dashboardName: string; missingRefs: string[] }>;
  } | null>(null);

  const [discoveryResult, setDiscoveryResult] = useState<{
    mode: string;
    suggestions: RelationSuggestionItem[];
  } | null>(null);
  const [selectedSuggestions, setSelectedSuggestions] = useState<Record<number, boolean>>({});

  // Draft override avoids synchronous setState inside useEffect
  const [draftModels, setDraftModels] = useState<SchemaModelMeta[] | null>(null);
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({});

  const [newDashName, setNewDashName] = useState('');

  const { data: ds, isLoading, refetch } = useQuery<DataSourceDetail>({
    queryKey: ['data-source', dataSourceId],
    queryFn: () => api.get<DataSourceDetail>(`/data-sources/${dataSourceId}`).then(res => res.data)
  });

  const sqlPolicyQuery = useQuery<RestrictedSqlStatusResponse>({
    queryKey: ['data-source-restricted-sql', dataSourceId],
    queryFn: async () => {
      const data = await api
        .get<RestrictedSqlStatusResponse>(`/data-sources/${dataSourceId}/restricted-sql`)
        .then(res => res.data);
      setSqlPolicyUser(prev => prev || data.username || '');
      setSqlPolicyViewsText(prev =>
        prev || (Object.keys(data.views || {}).length ? JSON.stringify(data.views, null, 2) : '')
      );
      return data;
    }
  });

  const saveSqlPolicyMutation = useMutation({
    mutationFn: async () => {
      let parsedViews: unknown;
      try {
        parsedViews = JSON.parse(sqlPolicyViewsText || '{}');
      } catch {
        throw new Error('Approved views must be valid JSON mapping view names to column arrays.');
      }
      return api.put<RestrictedSqlStatusResponse>(`/data-sources/${dataSourceId}/restricted-sql`, {
        username: sqlPolicyUser.trim(),
        ...(sqlPolicyPass ? { password: sqlPolicyPass } : {}),
        views: parsedViews
      }).then(res => res.data);
    },
    onSuccess: (status) => {
      setSqlPolicyPass('');
      queryClient.setQueryData(['data-source-restricted-sql', dataSourceId], status);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setBannerErr('');
      setBannerMsg('Verified and saved Restricted SQL policy.');
    },
    onError: (err: unknown) => {
      setBannerMsg('');
      setBannerErr(getApiErrorMessage(err, 'Restricted SQL verification failed.'));
    }
  });

  const clearSqlPolicyMutation = useMutation({
    mutationFn: () => api.delete<RestrictedSqlStatusResponse>(`/data-sources/${dataSourceId}/restricted-sql`).then(res => res.data),
    onSuccess: (status) => {
      setSqlPolicyUser('');
      setSqlPolicyPass('');
      setSqlPolicyViewsText('');
      queryClient.setQueryData(['data-source-restricted-sql', dataSourceId], status);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setBannerErr('');
      setBannerMsg('Cleared database Restricted SQL policy.');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to clear Restricted SQL policy.'));
    }
  });

  const modelsState: SchemaModelMeta[] = draftModels ?? ds?.models ?? [];

  const updateDraftModels = (updater: (current: SchemaModelMeta[]) => SchemaModelMeta[]) => {
    const base = structuredClone(draftModels ?? ds?.models ?? []);
    setDraftModels(updater(base));
  };

  const updateCurrencyMutation = useMutation({
    mutationFn: (currencySymbol: string) => api.put(`/data-sources/${dataSourceId}`, { currencySymbol }),
    onSuccess: () => {
      refetch();
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      setBannerMsg('Default currency updated.');
    }
  });

  const updateConsentMutation = useMutation({
    mutationFn: (aiExternalConsent: boolean) => api.put(`/data-sources/${dataSourceId}`, { aiExternalConsent }),
    onSuccess: (_res, nextValue) => {
      refetch();
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      setBannerMsg(
        nextValue
          ? 'External AI schema sharing enabled for this data source.'
          : 'External AI schema sharing disabled for this data source.'
      );
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to update AI schema-sharing preference'));
    }
  });

  const introspectMutation = useMutation({
    mutationFn: () =>
      api.post<{ tableCount: number; autoLinkedCount: number }>(`/data-sources/${dataSourceId}/introspect`),
    onSuccess: (res) => {
      setDraftModels(null);
      setDriftReport(null);
      refetch();
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      setBannerMsg(
        `Scanned ${res.data.tableCount} tables and auto-linked ${res.data.autoLinkedCount} relationships.`
      );
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Introspection failed'));
      setBannerMsg('');
    }
  });

  const checkDriftMutation = useMutation({
    mutationFn: () => api.get(`/data-sources/${dataSourceId}/schema-drift`).then(r => r.data),
    onSuccess: (data) => {
      setDriftReport(data);
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Schema drift check failed'));
    }
  });

  const scanRelationsMutation = useMutation({
    mutationFn: () =>
      api
        .get<{ mode: string; suggestions: RelationSuggestionItem[] }>(
          `/data-sources/${dataSourceId}/relation-suggestions`
        )
        .then(res => res.data),
    onSuccess: (data) => {
      setDiscoveryResult(data);
      const sel: Record<number, boolean> = {};
      (data.suggestions || []).forEach((s, idx) => {
        sel[idx] = s.confidence === 'high';
      });
      setSelectedSuggestions(sel);
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Relation scan failed'));
    }
  });

  const saveBulkRelationsMutation = useMutation({
    mutationFn: (rels: RelationSuggestionItem[]) =>
      api.post<{ createdCount: number }>(`/relations/${dataSourceId}/bulk`, { relations: rels }),
    onSuccess: (res) => {
      refetch();
      setDiscoveryResult(null);
      setBannerMsg(`Added ${res.data?.createdCount || 0} table relationships.`);
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to save relationships'));
    }
  });

  const saveSemanticsMutation = useMutation({
    mutationFn: (config: { models: SchemaModelMeta[] }) =>
      api.put(`/data-sources/${dataSourceId}/schema-config`, {
        config: {
          models: config.models.map(m => ({
            id: m.id,
            isVisible: m.isVisible,
            displayName: m.displayName,
            fields: (m.fields || []).map(f => ({
              id: f.id,
              isVisible: f.isVisible,
              displayName: f.displayName,
              semanticRole: f.semanticRole,
              displayFormat: f.displayFormat
            }))
          }))
        }
      }),
    onSuccess: () => {
      setDraftModels(null);
      refetch();
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      setBannerMsg('Column roles, formats, and visibility saved.');
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to save column settings'));
    }
  });

  const createDashMutation = useMutation({
    mutationFn: async (name: string) => {
      const res = await api.post<{ id: string }>('/dashboards', {
        name,
        description: `Dashboard powered by ${ds?.name}`,
        dataSourceId
      });
      await api.post(`/dashboards/${res.data.id}/auto-generate`, { replaceExisting: true, asDraft: true });
      return res;
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      router.push(`/admin/dashboard/${res.data.id}`);
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to create dashboard'));
    }
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1.5">
          <Link
            href="/super-admin/data-sources"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-text-muted hover:text-accent"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Data Sources
          </Link>
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-success-soft text-success rounded-xl border border-success-line">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-2xl font-black text-text-main tracking-tight">{ds?.name}</h1>
              <p className="text-xs font-mono text-text-muted">
                {ds?.host}:{ds?.port} / {ds?.database} · {ds?.models?.length || 0} tables · {ds?.relations?.length || 0} links
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <label className="inline-flex items-center gap-2 rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-semibold text-text-main cursor-pointer">
            <input
              type="checkbox"
              checked={!!ds?.aiExternalConsent}
              disabled={updateConsentMutation.isPending}
              onChange={(e) => updateConsentMutation.mutate(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-card-border text-accent"
            />
            <span>AI Schema Sharing</span>
          </label>

          <select
            value={['INR', 'USD', 'EUR', 'GBP'].includes(ds?.currencySymbol || '') ? ds?.currencySymbol : ''}
            onChange={(e) => updateCurrencyMutation.mutate(e.target.value)}
            aria-label="Default currency for amounts without a currency column"
            className="rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-bold text-text-main cursor-pointer"
          >
            <option value="">Default currency unspecified</option>
            <option value="INR">INR — Indian rupee</option>
            <option value="USD">USD — US dollar</option>
            <option value="EUR">EUR — Euro</option>
            <option value="GBP">GBP — British pound</option>
          </select>

          <button
            type="button"
            onClick={() => checkDriftMutation.mutate()}
            disabled={checkDriftMutation.isPending}
            className="inline-flex items-center gap-2 rounded-xl border border-card-border bg-card-bg hover:bg-surface-subtle px-3.5 py-2 text-xs font-bold text-text-main cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-accent ${checkDriftMutation.isPending ? 'animate-spin' : ''}`} />
            {checkDriftMutation.isPending ? 'Checking Drift...' : 'Check Drift'}
          </button>

          <button
            type="button"
            onClick={() => introspectMutation.mutate()}
            disabled={introspectMutation.isPending}
            className="inline-flex items-center gap-2 rounded-xl bg-success hover:bg-success-ink px-4 py-2.5 text-xs font-bold text-success-on shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${introspectMutation.isPending ? 'animate-spin' : ''}`} />
            {introspectMutation.isPending ? 'Scanning...' : 'Re-Scan Live DB'}
          </button>
        </div>
      </div>

      {driftReport && (
        <div
          className={`rounded-xl border p-4 text-xs space-y-2 ${
            driftReport.hasDrift || driftReport.affectedWidgets.length > 0
              ? 'border-warning-line bg-warning-soft text-warning-ink'
              : 'border-success-line bg-success-soft text-success-ink'
          }`}
        >
          {!driftReport.hasDrift && driftReport.affectedWidgets.length === 0 ? (
            <div className="font-semibold flex items-center gap-2">
              <Check className="h-4 w-4 shrink-0" />
              Live MySQL schema matches cached models. No drift detected.
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="font-bold">
                  Schema drift detected: +{driftReport.addedTables.length} tables, -{driftReport.missingTables.length} tables, +{driftReport.addedColumns.length} cols, -{driftReport.missingColumns.length} cols
                  {driftReport.affectedWidgets.length > 0 ? ` · ${driftReport.affectedWidgets.length} widget(s) affected` : ''}
                </div>
                {driftReport.affectedWidgets.length > 0 && (
                  <p className="text-[11px] font-semibold text-danger-ink">
                    Affected: {driftReport.affectedWidgets.slice(0, 3).map(w => `${w.dashboardName}: ${w.widgetTitle}`).join(', ')}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={introspectMutation.isPending}
                onClick={() => introspectMutation.mutate()}
                className="rounded-lg bg-accent px-3 py-1.5 text-[11px] font-bold text-on-accent hover:bg-accent-hover cursor-pointer"
              >
                Re-Sync Live Schema
              </button>
            </div>
          )}
        </div>
      )}

      {bannerMsg && (
        <div className="bg-success-soft border border-success-line text-success-ink text-xs p-3.5 rounded-xl flex items-center gap-2 font-semibold">
          <Check className="h-4 w-4 text-success shrink-0" />
          <span>{bannerMsg}</span>
        </div>
      )}
      {bannerErr && (
        <div className="bg-danger-soft border border-danger-line text-danger-ink text-xs p-3.5 rounded-xl flex items-center gap-2 font-semibold">
          <AlertCircle className="h-4 w-4 text-danger shrink-0" />
          <span>{bannerErr}</span>
        </div>
      )}

      <div className="flex gap-2 border-b border-card-border pb-2 flex-wrap">
        {[
          { id: 'relations' as const, label: `Discovered Relations (${ds?.relations?.length || 0})` },
          { id: 'semantics' as const, label: `Tables & Column Roles (${modelsState.length})` },
          { id: 'rulesets' as const, label: 'Rulesets & Recalibrate' },
          { id: 'sqlPolicy' as const, label: `Restricted SQL (${sqlPolicyQuery.data?.configured ? 'Active' : 'Setup'})` },
          { id: 'dashboards' as const, label: `Linked Dashboards (${ds?.dashboards?.length || 0})` }
        ].map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-bold rounded-xl transition-all cursor-pointer ${
              tab === t.id
                ? 'bg-accent text-on-accent shadow-sm'
                : 'bg-card-bg text-text-muted border border-card-border hover:text-text-main'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'relations' && (
        <div className="space-y-6">
          <div className="bg-card-bg border border-card-border rounded-2xl p-6 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-text-main">Smart Missing-Relation Finder</h2>
                <p className="text-xs text-text-muted mt-0.5">
                  Samples live table data and column patterns to find relationships even when foreign keys are missing.
                </p>
              </div>
              <button
                type="button"
                onClick={() => scanRelationsMutation.mutate()}
                disabled={scanRelationsMutation.isPending}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-accent-soft hover:bg-accent-subtle border border-accent-line text-xs font-bold text-accent-ink cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                {scanRelationsMutation.isPending ? 'Sampling DB Data...' : 'Scan for Missing Relations'}
              </button>
            </div>

            {discoveryResult && (
              <div className="border-t border-card-border pt-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-text-main">
                    Found {discoveryResult.suggestions.length} potential links (mode: {discoveryResult.mode})
                  </span>
                  {discoveryResult.suggestions.length > 0 && (
                    <button
                      type="button"
                      disabled={saveBulkRelationsMutation.isPending}
                      onClick={() => {
                        const chosen = discoveryResult.suggestions.filter((_, i) => !!selectedSuggestions[i]);
                        if (chosen.length > 0) saveBulkRelationsMutation.mutate(chosen);
                      }}
                      className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-on-accent font-bold cursor-pointer disabled:opacity-50"
                    >
                      Confirm Selected Links
                    </button>
                  )}
                </div>

                {discoveryResult.suggestions.length === 0 ? (
                  <p className="text-xs text-text-muted py-4 text-center">No additional missing relations detected.</p>
                ) : (
                  <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                    {discoveryResult.suggestions.map((sug, idx) => (
                      <label
                        key={idx}
                        className="flex items-start gap-3 p-3.5 rounded-xl border border-card-border bg-surface-subtle/50 hover:bg-surface-subtle cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={!!selectedSuggestions[idx]}
                          onChange={() =>
                            setSelectedSuggestions(prev => ({ ...prev, [idx]: !prev[idx] }))
                          }
                          className="mt-1 h-4 w-4 rounded border-card-border text-accent"
                        />
                        <div className="flex-1 space-y-1 text-xs">
                          <div className="flex items-center gap-2 flex-wrap font-bold">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] uppercase ${
                                sug.confidence === 'high'
                                  ? 'bg-success-subtle text-success-ink'
                                  : 'bg-warning-subtle text-warning-ink'
                              }`}
                            >
                              {sug.confidence}
                            </span>
                            <span className="font-mono text-text-main">
                              {sug.fromTable}.{sug.fromColumn}
                            </span>
                            <span className="text-accent">→</span>
                            <span className="font-mono text-success-ink">
                              {sug.toTable}.{sug.toColumn}
                            </span>
                          </div>
                          <p className="text-[11px] text-text-muted">{sug.reason}</p>
                          {sug.samplePreview && (
                            <p className="text-[11px] text-text-muted">
                              Preview: <span className="font-mono">{sug.samplePreview.sourceValue}</span> →{' '}
                              <span className="font-bold">{sug.samplePreview.targetLabel}</span>
                            </p>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="bg-card-bg border border-card-border rounded-2xl p-6 shadow-sm">
            <h3 className="text-sm font-bold text-text-main mb-4">Active Table Relationships</h3>
            {ds?.relations && ds.relations.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-card-border text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wider text-text-muted">
                      <th className="pb-2.5">Source</th>
                      <th className="pb-2.5">Target</th>
                      <th className="pb-2.5">Confidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-card-border">
                    {ds.relations.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2.5 font-mono font-bold text-text-main">
                          {r.fromTable}.{r.fromColumn}
                        </td>
                        <td className="py-2.5 font-mono font-bold text-success-ink">
                          {r.toTable}.{r.toColumn}
                        </td>
                        <td className="py-2.5">
                          <span className="px-2 py-0.5 rounded bg-surface-hover border border-card-border text-[10px] font-bold uppercase">
                            {r.confidence || (r.isManual ? 'manual' : 'high')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-text-muted">No relationships recorded yet.</p>
            )}
          </div>
        </div>
      )}

      {tab === 'semantics' && (
        <div className="bg-card-bg border border-card-border rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-text-main">Tables & Auto-Classified Column Roles</h2>
              <p className="text-xs text-text-muted">
                Dashmint uses these roles (Metric, Date, Dimension) to generate charts and currency formatting automatically.
              </p>
            </div>
            <button
              type="button"
              disabled={saveSemanticsMutation.isPending}
              onClick={() => saveSemanticsMutation.mutate({ models: modelsState })}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-xs font-bold text-on-accent cursor-pointer disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              Save Column Settings
            </button>
          </div>

          <div className="space-y-3">
            {modelsState.map((m, mIdx) => {
              const expanded = !!expandedModels[m.id];
              return (
                <div key={m.id} className="border border-card-border rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-surface-subtle flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedModels(prev => ({ ...prev, [m.id]: !prev[m.id] }))}
                      className="flex items-center gap-2 text-xs font-bold text-text-main cursor-pointer"
                    >
                      {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      <span>{m.displayName}</span>
                      <span className="font-mono text-[11px] text-text-muted">({m.name})</span>
                    </button>
                    <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-muted cursor-pointer">
                      <input
                        type="checkbox"
                        checked={m.isVisible}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateDraftModels(next => {
                            next[mIdx].isVisible = checked;
                            return next;
                          });
                        }}
                      />
                      Visible
                    </label>
                  </div>

                  {expanded && (
                    <div className="p-4 overflow-x-auto bg-card-bg border-t border-card-border">
                      <table className="min-w-full divide-y divide-card-border text-xs">
                        <thead>
                          <tr className="text-[10px] uppercase text-text-muted text-left">
                            <th className="pb-2">Show</th>
                            <th className="pb-2">Column</th>
                            <th className="pb-2">Label</th>
                            <th className="pb-2">DB Type</th>
                            <th className="pb-2">Role</th>
                            <th className="pb-2">Format</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-card-border">
                          {m.fields?.map((f, fIdx) => (
                            <tr key={f.id}>
                              <td className="py-2">
                                <input
                                  type="checkbox"
                                  checked={f.isVisible}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    updateDraftModels(next => {
                                      next[mIdx].fields[fIdx].isVisible = checked;
                                      return next;
                                    });
                                  }}
                                />
                              </td>
                              <td className="py-2 font-mono text-text-muted">{f.name}</td>
                              <td className="py-2">
                                <input
                                  type="text"
                                  value={f.displayName}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateDraftModels(next => {
                                      next[mIdx].fields[fIdx].displayName = val;
                                      return next;
                                    });
                                  }}
                                  className="border border-card-border rounded-lg px-2 py-1 text-xs w-40"
                                />
                              </td>
                              <td className="py-2 font-mono text-[11px] uppercase text-text-muted">{f.type}</td>
                              <td className="py-2">
                                <select
                                  value={f.semanticRole || 'dimension'}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateDraftModels(next => {
                                      next[mIdx].fields[fIdx].semanticRole = val;
                                      return next;
                                    });
                                  }}
                                  className="border border-card-border rounded-lg px-2 py-1 text-xs bg-card-bg"
                                >
                                  <option value="metric">Metric (Sum/Avg)</option>
                                  <option value="dimension">Dimension (Group)</option>
                                  <option value="date">Date / Time</option>
                                  <option value="id">ID / Key</option>
                                  <option value="text">Free Text</option>
                                </select>
                              </td>
                              <td className="py-2">
                                <select
                                  value={f.displayFormat || 'default'}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateDraftModels(next => {
                                      next[mIdx].fields[fIdx].displayFormat = val;
                                      return next;
                                    });
                                  }}
                                  className="border border-card-border rounded-lg px-2 py-1 text-xs bg-card-bg"
                                >
                                  <option value="default">Default</option>
                                  <option value="currency">Currency</option>
                                  <option value="number">Number</option>
                                  <option value="percent">Percent</option>
                                  <option value="date">Date</option>
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'rulesets' && (
        <RulesetManagerPanel scope="dataSource" targetId={dataSourceId} />
      )}

      {tab === 'sqlPolicy' && (
        <div className="bg-card-bg border border-card-border rounded-2xl p-6 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-text-main flex items-center gap-2">
                <ShieldCheck className="h-4.5 w-4.5 text-accent" />
                Restricted Custom SQL Policy
              </h2>
              <p className="text-xs text-text-muted mt-1">
                Configure a dedicated, separate MySQL read-only user granted <code className="font-mono">SELECT</code> only on approved reporting views. Required for Custom SQL Studio and SQL Templates.
              </p>
            </div>
            <span className={`rounded-full border px-3 py-1 text-[11px] font-bold ${
              sqlPolicyQuery.data?.configured
                ? 'border-success-line bg-success-soft text-success-ink'
                : 'border-warning-line bg-warning-soft text-warning-ink'
            }`}>
              {sqlPolicyQuery.data?.source === 'env'
                ? 'Active (Server Env)'
                : sqlPolicyQuery.data?.source === 'database'
                  ? 'Active (Encrypted DB)'
                  : 'Not Configured'}
            </span>
          </div>

          {sqlPolicyQuery.data?.envLocked && (
            <div className="rounded-xl border border-info-line bg-info-soft p-3.5 text-xs text-info-ink">
              This source&apos;s Restricted SQL policy is currently overridden by <code className="font-mono">DASHMINT_RESTRICTED_SQL_SOURCES</code> in server environment configuration.
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveSqlPolicyMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  Restricted MySQL Username *
                </label>
                <input
                  type="text"
                  required
                  disabled={sqlPolicyQuery.data?.envLocked}
                  value={sqlPolicyUser}
                  onChange={(e) => setSqlPolicyUser(e.target.value)}
                  placeholder="e.g. dashmint_reader"
                  className="w-full rounded-xl border border-card-border bg-card-bg px-3.5 py-2 text-sm disabled:opacity-50"
                />
                <p className="text-[11px] text-text-muted mt-1">
                  Must differ from primary sync user (<code className="font-mono">{ds?.username}</code>).
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  Password {sqlPolicyQuery.data?.source === 'database' ? '(leave blank to keep saved)' : '*'}
                </label>
                <input
                  type="password"
                  disabled={sqlPolicyQuery.data?.envLocked}
                  required={sqlPolicyQuery.data?.source !== 'database'}
                  value={sqlPolicyPass}
                  onChange={(e) => setSqlPolicyPass(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-card-border bg-card-bg px-3.5 py-2 text-sm disabled:opacity-50"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                Approved Reporting Views &amp; Columns (JSON) *
              </label>
              <textarea
                rows={6}
                required
                disabled={sqlPolicyQuery.data?.envLocked}
                value={sqlPolicyViewsText}
                onChange={(e) => setSqlPolicyViewsText(e.target.value)}
                spellCheck={false}
                placeholder={'{\n  "reporting_orders_view": ["id", "status", "total_amount", "created_at"]\n}'}
                className="w-full rounded-xl border border-card-border bg-card-bg p-3 font-mono text-xs disabled:opacity-50"
              />
            </div>

            {!sqlPolicyQuery.data?.envLocked && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="submit"
                  disabled={saveSqlPolicyMutation.isPending}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent hover:bg-accent-hover px-4 py-2 text-xs font-bold text-on-accent cursor-pointer disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saveSqlPolicyMutation.isPending ? 'Verifying Grants & Views...' : 'Test & Save Restricted SQL Policy'}
                </button>
                {sqlPolicyQuery.data?.source === 'database' && (
                  <button
                    type="button"
                    disabled={clearSqlPolicyMutation.isPending}
                    onClick={() => clearSqlPolicyMutation.mutate()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2 text-xs font-bold text-danger-ink hover:opacity-90 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Clear Saved Policy
                  </button>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      {tab === 'dashboards' && (
        <div className="bg-card-bg border border-card-border rounded-2xl p-6 shadow-sm space-y-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (newDashName.trim()) createDashMutation.mutate(newDashName.trim());
            }}
            className="flex flex-col sm:flex-row gap-3"
          >
            <input
              type="text"
              required
              value={newDashName}
              onChange={(e) => setNewDashName(e.target.value)}
              placeholder={`New dashboard name for ${ds?.database}...`}
              className="flex-1 rounded-xl border border-card-border px-4 py-2.5 text-sm"
            />
            <button
              type="submit"
              disabled={createDashMutation.isPending}
              className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-xs font-bold text-on-accent cursor-pointer disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              Create Dashboard on This DB
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {ds?.dashboards?.map((d) => (
              <div
                key={d.id}
                className="p-4 border border-card-border rounded-2xl flex items-center justify-between gap-3 bg-surface-subtle/60"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Layers className="h-4.5 w-4.5 text-accent shrink-0" />
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-text-main truncate">{d.name}</div>
                    <div className="text-xs text-text-muted truncate">{d.description || 'No description'}</div>
                  </div>
                </div>
                <Link
                  href={`/super-admin/dashboards/${d.id}`}
                  className="inline-flex items-center gap-1 text-xs font-bold text-accent hover:text-accent-ink shrink-0"
                >
                  Open <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
