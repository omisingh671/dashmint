'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, AlertCircle, Sparkles, ExternalLink, RotateCcw } from 'lucide-react';
import { getApiErrorMessage } from '@/lib/types';
import {
  bulkUpdateRecommendationStatus,
  discardDashboardDraft,
  generateDashboardRecommendations,
  generateDraftFromRecs,
  loadRecommendationsWorkflow,
  publishDashboardDraft,
  recommendationsKey,
  updateDashboardRecommendation,
  validateDashboardRecommendations,
  type DashboardRecommendationItem
} from '@/lib/semanticMeasures';

const inputClass = 'mt-1 block w-full rounded-lg border border-card-border bg-card-bg px-3 py-2 text-sm text-text-main';
const actionClass = 'min-h-8 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-on-accent disabled:opacity-50 cursor-pointer';
const secondaryClass = 'min-h-8 inline-flex items-center gap-1.5 rounded-lg border border-card-border bg-card-bg px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-subtle disabled:opacity-50 cursor-pointer';

const KIND_LABELS: Record<string, string> = {
  kpi: 'KPI',
  chart: 'Chart',
  filter: 'Filter',
  report: 'Report'
};

export default function RecommendationsTab({ dashboardId }: { dashboardId: string }) {
  const router = useRouter();
  const cache = useQueryClient();
  const baseId = useId();
  const [filterMode, setFilterMode] = useState<'all' | 'pending' | 'accepted' | 'rejected' | 'applied'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editPageName, setEditPageName] = useState('');
  const [editPurpose, setEditPurpose] = useState('');
  const [editChartType, setEditChartType] = useState<'kpi' | 'bar' | 'line' | 'area' | 'donut' | 'table'>('bar');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const dataQuery = useQuery({
    queryKey: recommendationsKey(dashboardId),
    queryFn: ({ signal }) => loadRecommendationsWorkflow(dashboardId, signal),
    retry: false
  });

  const refresh = () => {
    cache.invalidateQueries({ queryKey: recommendationsKey(dashboardId) });
    cache.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
    cache.invalidateQueries({ queryKey: ['reports', dashboardId] });
  };

  const generateMut = useMutation({
    mutationFn: (useAi: boolean) => generateDashboardRecommendations(dashboardId, useAi),
    onSuccess: res => {
      cache.setQueryData(recommendationsKey(dashboardId), res);
      setErrorMsg('');
      const meta = res.meta;
      setStatusMsg(
        meta?.aiNote
          ? meta.aiNote
          : `Generated ${res.recommendations.length} recommendations (${meta?.isExplorationMode ? 'Generic Exploration' : meta?.sourceUsed}).`
      );
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not generate recommendations.'))
  });

  const bulkMut = useMutation({
    mutationFn: (status: 'accepted' | 'rejected' | 'pending') =>
      bulkUpdateRecommendationStatus(dashboardId, { status, fromStatus: 'pending' }),
    onSuccess: res => {
      refresh();
      setErrorMsg('');
      setStatusMsg(`Updated ${res.updatedCount} pending recommendations.`);
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Bulk update failed.'))
  });

  const updateMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Parameters<typeof updateDashboardRecommendation>[2] }) =>
      updateDashboardRecommendation(dashboardId, id, payload),
    onSuccess: updated => {
      setEditingId(null);
      refresh();
      setErrorMsg('');
      setStatusMsg(`Saved changes to "${updated.title}" (${updated.status}).`);
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not update recommendation.'))
  });

  const validateMut = useMutation({
    mutationFn: (recIds?: string[]) => validateDashboardRecommendations(dashboardId, recIds),
    onSuccess: res => {
      refresh();
      setErrorMsg('');
      setStatusMsg(`Query validation complete: ${res.passedCount} passed, ${res.failedCount} failed.`);
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Query validation failed.'))
  });

  const generateDraftMut = useMutation({
    mutationFn: () => generateDraftFromRecs(dashboardId),
    onSuccess: res => {
      refresh();
      setErrorMsg('');
      setStatusMsg(`Generated ${res.pagesCreated} draft page(s), ${res.widgetsCreated} widget(s), and ${res.reportsCreated} report(s). Preview in Visual Dashboard before publishing.`);
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not generate draft dashboard.'))
  });

  const publishMut = useMutation({
    mutationFn: () => publishDashboardDraft(dashboardId, true),
    onSuccess: res => {
      refresh();
      setErrorMsg('');
      setStatusMsg(`Published ${res.pagesPublished} draft page(s) to live viewers.${res.revisionId ? ' Previous published layout saved to revision history.' : ''}`);
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not publish draft dashboard.'))
  });

  const discardDraftMut = useMutation({
    mutationFn: () => discardDashboardDraft(dashboardId),
    onSuccess: res => {
      refresh();
      setErrorMsg('');
      setStatusMsg(`Discarded ${res.discardedPages} draft page(s). Live published pages remain unchanged.`);
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not discard draft pages.'))
  });

  const buildPreviewMut = useMutation({
    mutationFn: async () => {
      if ((wf?.pendingCount ?? 0) > 0) {
        await bulkUpdateRecommendationStatus(dashboardId, { status: 'accepted', fromStatus: 'pending' });
      }
      await validateDashboardRecommendations(dashboardId, undefined);
      return generateDraftFromRecs(dashboardId);
    },
    onSuccess: () => {
      refresh();
      setErrorMsg('');
      router.push(`/admin/dashboard/${dashboardId}`);
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'One-click draft build failed.'))
  });

  const wf = dataQuery.data?.workflow;
  const recs = dataQuery.data?.recommendations ?? [];
  const filteredRecs = recs.filter(r => filterMode === 'all' || r.status === filterMode);

  const steps = [
    { key: 'connect', label: '1. Connect', done: Boolean(wf?.connect), href: `/super-admin/dashboards/${dashboardId}` },
    { key: 'discover', label: '2. Discover', done: Boolean(wf?.discover), href: `/super-admin/dashboards/${dashboardId}/data-model?section=tables` },
    { key: 'profile', label: '3. Profile', done: Boolean(wf?.profile), href: `/super-admin/dashboards/${dashboardId}/data-model?section=measures` },
    { key: 'aiSuggestions', label: '4. AI Suggestions', done: Boolean(wf?.aiSuggestions), href: `/super-admin/dashboards/${dashboardId}/recommendations`, current: true },
    { key: 'semanticReview', label: '5. Semantic Review', done: Boolean(wf?.semanticReview), href: `/super-admin/dashboards/${dashboardId}/data-model?section=measures` },
    { key: 'generate', label: '6. Draft Generate', done: Boolean(wf?.generate), href: `/super-admin/dashboards/${dashboardId}/recommendations` },
    { key: 'validate', label: '7. Validate', done: Boolean(wf?.validate), href: `/super-admin/dashboards/${dashboardId}/recommendations` },
    { key: 'publish', label: '8. Publish', done: Boolean(wf?.publish), href: `/admin/dashboard/${dashboardId}` }
  ];

  const beginEdit = (rec: DashboardRecommendationItem) => {
    setEditingId(rec.id);
    setEditTitle(rec.title);
    setEditPageName(rec.pageName);
    setEditPurpose(rec.purpose);
    setEditChartType((rec.specJson?.widgetType as typeof editChartType) || 'bar');
    setErrorMsg('');
  };

  return (
    <div className="space-y-5">
      <nav aria-label="Dashboard creation workflow" className="rounded-2xl border border-card-border bg-card-bg p-4">
        <ol className="grid gap-2 sm:grid-cols-4 lg:grid-cols-8">
          {steps.map(step => (
            <li key={step.key}>
              <Link
                href={step.href}
                aria-current={step.current ? 'step' : undefined}
                className={`flex items-center justify-between rounded-xl border px-2.5 py-2 text-xs font-bold transition-colors ${
                  step.done
                    ? 'border-success-line bg-success-soft text-success-ink'
                    : step.current
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-card-border bg-surface-subtle text-text-muted'
                }`}
              >
                <span className="truncate">{step.label}</span>
                {step.done && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              </Link>
            </li>
          ))}
        </ol>
      </nav>

      <section className="space-y-4 rounded-2xl border border-card-border bg-card-bg p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-text-main">Intelligent Analytics Recommendations</h2>
            <p className="text-sm text-text-muted">
              Review AI and analytical suggestions with full purpose, calculation, assumptions, and live query verification before generating draft pages or publishing to viewers.
            </p>
            {dataQuery.data && (
              <p className="mt-1 text-xs text-text-muted">
                Domain: <span className="font-bold uppercase text-text-main">{dataQuery.data.domain}</span>
                {dataQuery.data.domainConfidence !== null
                  ? ` (${Math.round(dataQuery.data.domainConfidence * 100)}% confidence)`
                  : ' (Generic exploration fallback)'}
                {' · '}
                {wf?.hasDraftPages
                  ? `${wf.draftPageCount} unpublished draft page(s) ready to review`
                  : `${wf?.publishedPageCount ?? 0} published page(s)`}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={actionClass}
              disabled={generateMut.isPending}
              onClick={() => generateMut.mutate(Boolean(dataQuery.data?.aiExternalConsent))}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {generateMut.isPending ? 'Generating...' : recs.length > 0 ? 'Refresh Recommendations' : 'Generate Recommendations'}
            </button>
            {(wf?.pendingCount ?? 0) > 0 && (
              <button
                type="button"
                className={secondaryClass}
                disabled={bulkMut.isPending}
                onClick={() => bulkMut.mutate('accepted')}
              >
                Accept All Pending ({wf?.pendingCount})
              </button>
            )}
          </div>
        </div>

        {(errorMsg || dataQuery.isError) && (
          <p role="alert" className="flex items-center gap-1.5 rounded-xl border border-danger-line bg-danger-soft px-3 py-2 text-xs font-semibold text-danger-ink">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {errorMsg || getApiErrorMessage(dataQuery.error, 'Could not load recommendations.')}
          </p>
        )}
        {statusMsg && (
          <p role="status" aria-live="polite" className="rounded-xl border border-card-border bg-surface-subtle px-3 py-2 text-xs font-semibold text-text-main">
            {statusMsg}
          </p>
        )}

        {recs.length > 0 &&
          (wf?.acceptedCount ?? 0) === 0 &&
          (wf?.pendingCount ?? 0) === 0 &&
          !wf?.hasDraftPages && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent-line bg-accent-soft px-3.5 py-2.5 text-xs text-accent-ink">
              <span>
                All {recs.filter(r => r.status === 'applied').length || recs.length} recommendation(s) in this list are already applied ({wf?.publishedPageCount ?? 0} live page(s) published), so draft build actions are idle. Click <strong>Refresh Recommendations</strong> above to propose new visuals using your updated Rulesets, or open the dashboard directly.
              </span>
              <Link
                href={`/admin/dashboard/${dashboardId}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-card-bg border border-accent-line px-3 py-1.5 text-xs font-bold text-accent-ink hover:bg-surface-subtle shrink-0"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Open Visual Dashboard
              </Link>
            </div>
          )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-y border-card-border py-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter recommendations by status">
            {(['all', 'pending', 'accepted', 'applied', 'rejected'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                aria-pressed={filterMode === mode}
                onClick={() => setFilterMode(mode)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold capitalize cursor-pointer ${
                  filterMode === mode
                    ? 'bg-accent text-on-accent'
                    : 'bg-surface-subtle text-text-muted hover:text-text-main'
                }`}
              >
                {mode} ({mode === 'all' ? recs.length : recs.filter(r => r.status === mode).length})
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="min-h-8 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-bold text-on-accent hover:bg-accent-hover disabled:opacity-50 cursor-pointer shadow-xs"
              disabled={((wf?.acceptedCount ?? 0) === 0 && (wf?.pendingCount ?? 0) === 0) || buildPreviewMut.isPending}
              onClick={() => buildPreviewMut.mutate()}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {buildPreviewMut.isPending ? 'Building & Validating Draft...' : '1-Click Validate & Preview Draft'}
            </button>
            <button
              type="button"
              className={secondaryClass}
              disabled={(wf?.acceptedCount ?? 0) === 0 || validateMut.isPending}
              onClick={() => validateMut.mutate(undefined)}
            >
              {validateMut.isPending ? 'Validating...' : `1. Validate Accepted (${wf?.acceptedCount ?? 0})`}
            </button>
            <button
              type="button"
              className={secondaryClass}
              disabled={(wf?.acceptedCount ?? 0) === 0 || generateDraftMut.isPending}
              onClick={() => generateDraftMut.mutate()}
            >
              {generateDraftMut.isPending ? 'Generating Draft...' : '2. Generate Draft Dashboard'}
            </button>
            {wf?.hasDraftPages && (
              <>
                <Link
                  href={`/admin/dashboard/${dashboardId}`}
                  className={secondaryClass}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  Preview Draft Canvas
                </Link>
                <button
                  type="button"
                  className="min-h-8 inline-flex items-center gap-1.5 rounded-lg bg-success px-3 py-1.5 text-xs font-bold text-success-on hover:bg-success-ink disabled:opacity-50 cursor-pointer"
                  disabled={publishMut.isPending}
                  onClick={() => publishMut.mutate()}
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  {publishMut.isPending ? 'Publishing...' : '3. Publish Draft to Viewers'}
                </button>
                <button
                  type="button"
                  className={secondaryClass}
                  disabled={discardDraftMut.isPending}
                  onClick={() => discardDraftMut.mutate()}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Discard Draft
                </button>
              </>
            )}
          </div>
        </div>

        {filteredRecs.length === 0 ? (
          <p className="py-4 text-sm text-text-muted">
            {recs.length === 0
              ? 'No recommendations saved yet. Click "Generate Recommendations" to build KPIs, charts, filters, and reports from your schema.'
              : 'No recommendations match this status filter.'}
          </p>
        ) : (
          <ul className="space-y-3">
            {filteredRecs.map(rec => (
              <li key={rec.id} className="space-y-2 rounded-xl border border-card-border p-4 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-surface-subtle px-2 py-0.5 font-bold uppercase text-text-main">
                        {KIND_LABELS[rec.kind] ?? rec.kind}
                      </span>
                      <span className="text-sm font-bold text-text-main">{rec.title}</span>
                      <span className="rounded-full border border-card-border px-2 py-0.5 font-semibold text-text-muted">
                        Page: {rec.pageName}
                      </span>
                      <span className="rounded-full border border-card-border px-2 py-0.5 font-semibold uppercase text-text-main">
                        {rec.status}
                      </span>
                      <span className="text-text-muted tabular-nums">
                        {Math.round(rec.confidence * 100)}% confidence · {rec.source}
                      </span>
                      {rec.validationStatus !== 'unverified' && (
                        <span
                          className={`rounded-full border px-2 py-0.5 font-bold uppercase ${
                            rec.validationStatus === 'passed'
                              ? 'border-success-line bg-success-soft text-success-ink'
                              : 'border-danger-line bg-danger-soft text-danger-ink'
                          }`}
                        >
                          Query {rec.validationStatus}
                        </span>
                      )}
                    </div>
                    <p className="text-text-main">
                      <span className="font-semibold">Purpose:</span> {rec.purpose}
                    </p>
                    <p className="font-mono text-[11px] text-text-muted">
                      <span className="font-sans font-semibold text-text-main">Calculation:</span> {rec.calculation}
                    </p>
                    {rec.assumptions && (
                      <p className="text-text-muted">
                        <span className="font-semibold text-text-main">Assumptions:</span> {rec.assumptions}
                      </p>
                    )}
                    {rec.validationNote && (
                      <p className="text-text-muted">{rec.validationNote}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      className={secondaryClass}
                      disabled={validateMut.isPending}
                      onClick={() => validateMut.mutate([rec.id])}
                    >
                      Test Query<span className="sr-only"> for {rec.title}</span>
                    </button>
                    {rec.status !== 'accepted' && rec.status !== 'applied' && (
                      <button
                        type="button"
                        className={actionClass}
                        disabled={updateMut.isPending}
                        onClick={() => updateMut.mutate({ id: rec.id, payload: { status: 'accepted' } })}
                      >
                        Accept<span className="sr-only"> {rec.title}</span>
                      </button>
                    )}
                    {rec.status !== 'rejected' && rec.status !== 'applied' && (
                      <button
                        type="button"
                        className={secondaryClass}
                        disabled={updateMut.isPending}
                        onClick={() => updateMut.mutate({ id: rec.id, payload: { status: 'rejected' } })}
                      >
                        Reject<span className="sr-only"> {rec.title}</span>
                      </button>
                    )}
                    {(rec.status === 'accepted' || rec.status === 'rejected') && (
                      <button
                        type="button"
                        className={secondaryClass}
                        disabled={updateMut.isPending}
                        onClick={() => updateMut.mutate({ id: rec.id, payload: { status: 'pending' } })}
                      >
                        Reset<span className="sr-only"> {rec.title}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={secondaryClass}
                      onClick={() => beginEdit(rec)}
                    >
                      Edit<span className="sr-only"> {rec.title}</span>
                    </button>
                  </div>
                </div>

                {editingId === rec.id && (
                  <form
                    aria-labelledby={`${baseId}-edit-${rec.id}`}
                    className="grid gap-3 rounded-lg border border-card-border bg-surface-subtle p-3 sm:grid-cols-2"
                    onSubmit={e => {
                      e.preventDefault();
                      const nextSpec =
                        rec.kind === 'chart'
                          ? { ...rec.specJson, widgetType: editChartType }
                          : undefined;
                      updateMut.mutate({
                        id: rec.id,
                        payload: {
                          title: editTitle,
                          pageName: editPageName,
                          purpose: editPurpose,
                          ...(nextSpec ? { specJson: nextSpec } : {})
                        }
                      });
                    }}
                  >
                    <p id={`${baseId}-edit-${rec.id}`} className="font-bold text-text-main sm:col-span-2">
                      Edit recommendation &ldquo;{rec.title}&rdquo;
                    </p>
                    <div>
                      <label htmlFor={`${baseId}-title-${rec.id}`} className="block font-medium text-text-main">
                        Title
                      </label>
                      <input
                        id={`${baseId}-title-${rec.id}`}
                        name="title"
                        className={inputClass}
                        required
                        maxLength={120}
                        value={editTitle}
                        onChange={e => setEditTitle(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor={`${baseId}-page-${rec.id}`} className="block font-medium text-text-main">
                        Target Page
                      </label>
                      <input
                        id={`${baseId}-page-${rec.id}`}
                        name="pageName"
                        className={inputClass}
                        required
                        maxLength={80}
                        value={editPageName}
                        onChange={e => setEditPageName(e.target.value)}
                      />
                    </div>
                    {rec.kind === 'chart' && (
                      <div>
                        <label htmlFor={`${baseId}-type-${rec.id}`} className="block font-medium text-text-main">
                          Chart Type
                        </label>
                        <select
                          id={`${baseId}-type-${rec.id}`}
                          name="widgetType"
                          className={inputClass}
                          value={editChartType}
                          onChange={e => setEditChartType(e.target.value as typeof editChartType)}
                        >
                          <option value="bar">Bar</option>
                          <option value="line">Line</option>
                          <option value="area">Area</option>
                          <option value="donut">Donut</option>
                          <option value="table">Table</option>
                        </select>
                      </div>
                    )}
                    <div className={rec.kind === 'chart' ? '' : 'sm:col-span-2'}>
                      <label htmlFor={`${baseId}-purpose-${rec.id}`} className="block font-medium text-text-main">
                        Purpose
                      </label>
                      <input
                        id={`${baseId}-purpose-${rec.id}`}
                        name="purpose"
                        className={inputClass}
                        required
                        maxLength={400}
                        value={editPurpose}
                        onChange={e => setEditPurpose(e.target.value)}
                      />
                    </div>
                    <div className="flex gap-2 sm:col-span-2">
                      <button type="submit" className={actionClass} disabled={updateMut.isPending}>
                        Save Changes
                      </button>
                      <button type="button" className={secondaryClass} onClick={() => setEditingId(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
