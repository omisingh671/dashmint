'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wand2
} from 'lucide-react';
import { getApiErrorMessage } from '@/lib/types';
import { useTechnicalMode } from '@/lib/technicalMode';
import {
  loadDataSourceRuleset,
  measureListKey,
  parseRulesetTextApi,
  recalibrateDashboardsApi,
  recommendationsKey,
  rulesetQueryKey,
  saveDataSourceRulesetApi,
  semanticCatalogKey,
  suggestDataSourceRulesetApi,
  type ActiveFilterRule,
  type CanonicalColumnRule,
  type DataSourceRuleset,
  type EnumMappingRule,
  type ExistsRule,
  type HiddenColumnRule,
  type RecalibrateDashboardResult,
  type RequiredGroupByRule
} from '@/lib/semanticMeasures';

const EMPTY_RULESET: DataSourceRuleset = {
  activeFilters: [],
  canonicalColumns: [],
  hiddenColumns: [],
  requiredGroupBy: [],
  enumMappings: [],
  existsRules: []
};

const inputClass =
  'block w-full rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs text-text-main';
const primaryBtnClass =
  'min-h-8 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-bold text-on-accent hover:bg-accent-hover disabled:opacity-50 cursor-pointer';
const secondaryBtnClass =
  'min-h-8 inline-flex items-center gap-1.5 rounded-lg border border-card-border bg-card-bg px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-subtle disabled:opacity-50 cursor-pointer';

function mergeRulesets(base: DataSourceRuleset, incoming: DataSourceRuleset): DataSourceRuleset {
  const dedupe = <T,>(items: T[], keyFn: (x: T) => string) => {
    const map = new Map<string, T>();
    for (const item of items) {
      map.set(keyFn(item), item);
    }
    return [...map.values()];
  };
  return {
    activeFilters: dedupe(
      [...base.activeFilters, ...incoming.activeFilters],
      r => `${r.table}.${r.field}:${r.operator}:${JSON.stringify(r.value ?? null)}`
    ),
    canonicalColumns: dedupe(
      [...base.canonicalColumns, ...incoming.canonicalColumns],
      c => `${c.table}.${c.field}:${c.preferredOver ?? ''}`
    ),
    hiddenColumns: dedupe(
      [...base.hiddenColumns, ...incoming.hiddenColumns],
      h => `${h.table}.${h.field}`
    ),
    requiredGroupBy: dedupe(
      [...base.requiredGroupBy, ...incoming.requiredGroupBy],
      g => `${g.table}.${g.field}:${g.whenMetricField ?? ''}`
    ),
    enumMappings: dedupe(
      [...base.enumMappings, ...incoming.enumMappings],
      e => `${e.table}.${e.field}:${e.exactValue}:${e.alias}`
    ),
    existsRules: dedupe(
      [...(base.existsRules ?? []), ...(incoming.existsRules ?? [])],
      ex => `${ex.table}->${ex.targetTable}`
    )
  };
}

export default function RulesetManagerPanel({
  scope,
  targetId,
  onDirtyChange
}: {
  scope: 'dashboard' | 'dataSource';
  targetId: string;
  onDirtyChange?: (dirty: boolean, resetDraft: () => void) => void;
}) {
  const cache = useQueryClient();
  const baseId = useId();

  const targetKey = `${scope}:${targetId}`;
  const [draftRuleset, setDraftRuleset] = useState<DataSourceRuleset | null>(null);
  const [draftContext, setDraftContext] = useState<string | null>(null);
  const [importBoxKey, setImportBoxKey] = useState<string | null>(null);
  const [importState, setImportState] = useState<{ key: string; text: string } | null>(null);
  const [applyHiddenOnSave, setApplyHiddenOnSave] = useState(true);

  // Recalibration options
  const [updateSavedAssets, setUpdateSavedAssets] = useState(true);
  const [refreshSemantics, setRefreshSemantics] = useState(true);
  const [regenerateRecommendations, setRegenerateRecommendations] = useState(true);
  const [generateDraft, setGenerateDraft] = useState(false);
  const [selectedDashIds, setSelectedDashIds] = useState<string[] | null>(null);

  const [technicalMode] = useTechnicalMode();
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [advancedOverride, setAdvancedOverride] = useState<boolean | null>(null);
  const showAdvancedRules = advancedOverride ?? technicalMode;
  const [showJsonBox, setShowJsonBox] = useState(false);
  const [jsonImportText, setJsonImportText] = useState('');
  const [recalibrateResults, setRecalibrateResults] = useState<RecalibrateDashboardResult[] | null>(null);

  // New Active Filter quick-add row
  const [newFilterTable, setNewFilterTable] = useState('');
  const [newFilterField, setNewFilterField] = useState('');
  const [newFilterOp, setNewFilterOp] = useState<ActiveFilterRule['operator']>('equals');
  const [newFilterVal, setNewFilterVal] = useState('0');
  const [newFilterExempt, setNewFilterExempt] = useState('');

  // New Canonical / Hidden / Enum quick-add states
  const [newHiddenTable, setNewHiddenTable] = useState('');
  const [newHiddenField, setNewHiddenField] = useState('');
  const [newHiddenReason, setNewHiddenReason] = useState('');

  const [newCanonTable, setNewCanonTable] = useState('');
  const [newCanonField, setNewCanonField] = useState('');
  const [newCanonOver, setNewCanonOver] = useState('');

  const [newEnumTable, setNewEnumTable] = useState('');
  const [newEnumField, setNewEnumField] = useState('');
  const [newEnumAlias, setNewEnumAlias] = useState('');
  const [newEnumExact, setNewEnumExact] = useState('');

  const query = useQuery({
    queryKey: rulesetQueryKey(scope, targetId),
    queryFn: ({ signal }) => loadDataSourceRuleset(scope, targetId, signal),
    retry: false
  });

  const payload = query.data;
  const models = payload?.models ?? [];
  const ruleset = draftRuleset ?? payload?.ruleset ?? EMPTY_RULESET;
  const domainContext = draftContext ?? payload?.domainContext ?? '';
  const showImportBox = importBoxKey === targetKey;
  const rawImportText = importState?.key === targetKey ? importState.text : domainContext;
  const setRawImportText = useCallback(
    (text: string) => setImportState({ key: targetKey, text }),
    [targetKey]
  );
  const setShowImportBox = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) =>
      setImportBoxKey(prev => {
        const cur = prev === targetKey;
        const resolved = typeof next === 'function' ? next(cur) : next;
        return resolved ? targetKey : null;
      }),
    [targetKey]
  );
  const hasUnsavedDraft = draftRuleset !== null || draftContext !== null;

  const resetDraft = useCallback(() => {
    setDraftRuleset(null);
    setDraftContext(null);
    setImportState(null);
    setImportBoxKey(null);
  }, []);

  useEffect(() => {
    if (!onDirtyChange) return;
    onDirtyChange(hasUnsavedDraft, resetDraft);
    return () => onDirtyChange(false, resetDraft);
  }, [onDirtyChange, hasUnsavedDraft, resetDraft]);

  const updateRuleset = (updater: (cur: DataSourceRuleset) => DataSourceRuleset) => {
    setDraftRuleset(updater(structuredClone(ruleset)));
  };

  const fieldsForTable = (tableName: string) =>
    models.find(m => m.name === tableName)?.fields ?? [];

  const invalidateRelated = (dataSourceId?: string) => {
    cache.invalidateQueries({ queryKey: rulesetQueryKey(scope, targetId) });
    if (scope === 'dashboard') {
      cache.invalidateQueries({ queryKey: semanticCatalogKey(targetId) });
      cache.invalidateQueries({ queryKey: recommendationsKey(targetId) });
      cache.invalidateQueries({ queryKey: measureListKey(targetId) });
      cache.invalidateQueries({ queryKey: ['dashboard', targetId] });
      cache.invalidateQueries({ queryKey: ['dashboard-pages', targetId] });
      cache.invalidateQueries({ queryKey: ['reports', targetId] });
    } else if (dataSourceId) {
      cache.invalidateQueries({ queryKey: ['data-source', dataSourceId] });
    }
  };

  const suggestMut = useMutation({
    mutationFn: () => suggestDataSourceRulesetApi(scope, targetId),
    onSuccess: res => {
      setDraftRuleset(mergeRulesets(ruleset, res.ruleset));
      if (!domainContext.trim() && res.suggestedDomainContext) {
        setDraftContext(res.suggestedDomainContext);
        if (!rawImportText.trim()) {
          setRawImportText(res.suggestedDomainContext);
        }
      }
      setErrorMsg('');
      setStatusMsg(res.notes[0] ?? 'Auto-detected ruleset merged into draft. Review and click Save Ruleset.');
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not auto-detect ruleset from schema.'))
  });

  const parseTextMut = useMutation({
    mutationFn: async (saveImmediately: boolean) => {
      const parsed = await parseRulesetTextApi(scope, targetId, rawImportText);
      const nextRuleset = mergeRulesets(ruleset, parsed.ruleset);
      const nextContext = parsed.domainContext;
      if (!saveImmediately) {
        return { parsed, nextRuleset, nextContext, saved: null };
      }
      const saved = await saveDataSourceRulesetApi(scope, targetId, {
        domainContext: nextContext.trim() || null,
        ruleset: nextRuleset,
        applyHiddenColumns: applyHiddenOnSave
      });
      return { parsed, nextRuleset, nextContext, saved };
    },
    onSuccess: ({ parsed, nextRuleset, nextContext, saved }) => {
      setErrorMsg('');
      if (saved) {
        setDraftRuleset(null);
        setDraftContext(null);
        setImportState(null);
        cache.setQueryData(rulesetQueryKey(scope, targetId), saved);
        invalidateRelated(saved.dataSourceId);
        setStatusMsg(
          `Parsed & saved DB Context for "${saved.name}" (${saved.ruleset.activeFilters.length} active filters, ${saved.ruleset.canonicalColumns.length} canonical columns` +
            (saved.hiddenFieldsUpdated ? `, ${saved.hiddenFieldsUpdated} columns hidden` : '') +
            ').'
        );
        return;
      }
      setDraftRuleset(nextRuleset);
      setDraftContext(nextContext);
      setRawImportText(nextContext);
      setStatusMsg(
        parsed.summary.length
          ? `Parsed ${parsed.summary.join(', ')} into draft. Click Save Ruleset to persist.`
          : 'Imported domain context into draft. Review and click Save Ruleset.'
      );
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not parse ruleset text.'))
  });

  const saveMut = useMutation({
    mutationFn: () =>
      saveDataSourceRulesetApi(scope, targetId, {
        domainContext: domainContext.trim() || null,
        ruleset,
        applyHiddenColumns: applyHiddenOnSave
      }),
    onSuccess: saved => {
      setDraftRuleset(null);
      setDraftContext(null);
      setImportState(null);
      cache.setQueryData(rulesetQueryKey(scope, targetId), saved);
      invalidateRelated(saved.dataSourceId);
      setErrorMsg('');
      setStatusMsg(
        `Saved ruleset for "${saved.name}" (${saved.ruleset.activeFilters.length} active filters, ${saved.ruleset.canonicalColumns.length} canonical columns` +
          (saved.hiddenFieldsUpdated ? `, ${saved.hiddenFieldsUpdated} columns hidden` : '') +
          ').'
      );
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not save ruleset.'))
  });

  const recalibrateMut = useMutation({
    mutationFn: async () => {
      if (hasUnsavedDraft) {
        await saveDataSourceRulesetApi(scope, targetId, {
          domainContext: domainContext.trim() || null,
          ruleset,
          applyHiddenColumns: applyHiddenOnSave
        });
        setDraftRuleset(null);
        setDraftContext(null);
      }
      return recalibrateDashboardsApi(scope, targetId, {
        applyHiddenColumns: applyHiddenOnSave,
        updateSavedAssets,
        refreshSemantics,
        regenerateRecommendations,
        generateDraft,
        useAi: true,
        ...(scope === 'dataSource' && selectedDashIds ? { dashboardIds: selectedDashIds } : {})
      });
    },
    onSuccess: res => {
      setRecalibrateResults(res.results);
      invalidateRelated(payload?.dataSourceId);
      setErrorMsg('');
      const totalWidgets = res.results.reduce((acc, r) => acc + r.widgetsValidated, 0);
      const totalUpdated = res.results.reduce((acc, r) => acc + r.widgetsUpdated + r.reportsUpdated, 0);
      setStatusMsg(
        `Recalibrated ${res.results.length} dashboard(s): ${totalWidgets} widget(s) verified, ${totalUpdated} saved definition(s) upgraded.`
      );
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Dashboard recalibration failed.'))
  });

  const addActiveFilter = () => {
    const table = newFilterTable || models[0]?.name || '';
    const field = newFilterField || fieldsForTable(table)[0]?.name || '';
    if (!table || !field) return;

    const needsValue = newFilterOp !== 'isNull' && newFilterOp !== 'isNotNull';
    let parsedVal: ActiveFilterRule['value'];
    if (needsValue) {
      if (newFilterOp === 'in') {
        parsedVal = newFilterVal
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
          .map(s => (/^-?\d+(?:\.\d+)?$/.test(s) ? Number(s) : s));
      } else if (/^-?\d+(?:\.\d+)?$/.test(newFilterVal.trim())) {
        parsedVal = Number(newFilterVal.trim());
      } else {
        parsedVal = newFilterVal.trim();
      }
    }

    const exempt = newFilterExempt
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    updateRuleset(cur => ({
      ...cur,
      activeFilters: [
        ...cur.activeFilters,
        {
          table,
          field,
          operator: newFilterOp,
          ...(needsValue ? { value: parsedVal } : {}),
          ...(exempt.length ? { exemptWhenJoinedFrom: exempt } : {}),
          note: 'Custom rule'
        }
      ]
    }));
    setNewFilterExempt('');
  };

  const addHiddenCol = () => {
    const table = newHiddenTable || models[0]?.name || '';
    const field = newHiddenField || fieldsForTable(table)[0]?.name || '';
    if (!table || !field) return;
    updateRuleset(cur => ({
      ...cur,
      hiddenColumns: [
        ...cur.hiddenColumns,
        { table, field, ...(newHiddenReason.trim() ? { reason: newHiddenReason.trim() } : {}) }
      ]
    }));
    setNewHiddenReason('');
  };

  const addCanonicalCol = () => {
    const table = newCanonTable || models[0]?.name || '';
    const field = newCanonField || fieldsForTable(table)[0]?.name || '';
    if (!table || !field) return;
    updateRuleset(cur => ({
      ...cur,
      canonicalColumns: [
        ...cur.canonicalColumns,
        {
          table,
          field,
          ...(newCanonOver.trim() ? { preferredOver: newCanonOver.trim() } : {})
        }
      ]
    }));
    setNewCanonOver('');
  };

  const addEnumMapping = () => {
    const table = newEnumTable || models[0]?.name || '';
    const field = newEnumField || fieldsForTable(table)[0]?.name || '';
    if (!table || !field || !newEnumAlias.trim() || !newEnumExact.trim()) return;
    updateRuleset(cur => ({
      ...cur,
      enumMappings: [
        ...cur.enumMappings,
        {
          table,
          field,
          alias: newEnumAlias.trim(),
          exactValue: newEnumExact.trim()
        }
      ]
    }));
    setNewEnumAlias('');
    setNewEnumExact('');
  };

  if (query.isLoading) {
    return (
      <section className="rounded-2xl border border-card-border bg-card-bg p-5">
        <p className="text-xs text-text-muted">Loading data source ruleset...</p>
      </section>
    );
  }

  const allDashboards = payload?.dashboards ?? [];
  const activeDashSelection = selectedDashIds ?? allDashboards.map(d => d.id);

  return (
    <section className="space-y-5 rounded-2xl border border-card-border bg-card-bg p-5 shadow-xs">
      {/* Header + Few-Click Quick Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-bold text-text-main">Data Cleaning &amp; Accuracy Rules</h2>
            {payload?.name && (
              <span className="rounded-full border border-info-line bg-info-soft px-2.5 py-0.5 text-[11px] font-bold text-info-ink">
                Data Source Scope: {payload.name}
                {allDashboards.length > 0 ? ` (${allDashboards.length} dashboard${allDashboards.length === 1 ? '' : 's'})` : ''}
              </span>
            )}
            {scope === 'dashboard' && payload?.dataSourceId && (
              <Link
                href={`/super-admin/data-sources/${payload.dataSourceId}?tab=rulesets`}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-accent hover:underline"
              >
                Source View <ExternalLink className="h-3 w-3" />
              </Link>
            )}
            {hasUnsavedDraft && (
              <span className="rounded-full border border-warning-line bg-warning-soft px-2.5 py-0.5 text-[11px] font-bold text-warning-ink">
                Unsaved changes
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-text-muted">
            Automatically exclude deleted or inactive rows, hide sensitive columns, and keep dashboards accurate across every dashboard on this source.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={secondaryBtnClass}
            disabled={!models.length || suggestMut.isPending}
            onClick={() => suggestMut.mutate()}
          >
            <Wand2 className="h-3.5 w-3.5" />
            {suggestMut.isPending ? 'Detecting...' : 'Auto-Detect from Schema'}
          </button>

          <button
            type="button"
            className={secondaryBtnClass}
            onClick={() => setShowImportBox(v => !v)}
          >
            <FileText className="h-3.5 w-3.5" />
            {showImportBox
              ? 'Close DB Context'
              : domainContext.trim()
                ? 'DB Context (Saved)'
                : 'DB Context'}
          </button>

          <button
            type="button"
            className={secondaryBtnClass}
            onClick={() => {
              if (!showJsonBox) setJsonImportText(JSON.stringify(ruleset, null, 2));
              setShowJsonBox(v => !v);
            }}
          >
            <Code2 className="h-3.5 w-3.5" />
            {showJsonBox ? 'Close JSON' : 'JSON Import / Export'}
          </button>

          <button
            type="button"
            className={primaryBtnClass}
            disabled={saveMut.isPending}
            onClick={() => saveMut.mutate()}
          >
            <Save className="h-3.5 w-3.5" />
            {saveMut.isPending ? 'Saving...' : 'Save Ruleset'}
          </button>
        </div>
      </div>

      {showJsonBox && (
        <div className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-text-main">Structured Ruleset JSON</h3>
              <p className="text-[11px] text-text-muted">
                Export rules for staging/production parity or paste a validated DataSourceRuleset JSON object into draft.
              </p>
            </div>
            <button
              type="button"
              className={secondaryBtnClass}
              onClick={() => {
                void navigator.clipboard?.writeText(JSON.stringify(ruleset, null, 2));
                setStatusMsg('Copied ruleset JSON to clipboard.');
              }}
            >
              <Copy className="h-3.5 w-3.5" /> Copy Current JSON
            </button>
          </div>
          <textarea
            rows={8}
            spellCheck={false}
            value={jsonImportText}
            onChange={e => setJsonImportText(e.target.value)}
            aria-label="Structured ruleset JSON"
            className="w-full rounded-xl border border-card-border bg-inverse p-3 font-mono text-xs text-on-inverse"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={primaryBtnClass}
              onClick={() => {
                try {
                  const parsed = JSON.parse(jsonImportText) as Partial<DataSourceRuleset>;
                  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error('Root JSON value must be an object.');
                  }
                  const normalized: DataSourceRuleset = {
                    activeFilters: Array.isArray(parsed.activeFilters) ? parsed.activeFilters : [],
                    canonicalColumns: Array.isArray(parsed.canonicalColumns) ? parsed.canonicalColumns : [],
                    hiddenColumns: Array.isArray(parsed.hiddenColumns) ? parsed.hiddenColumns : [],
                    requiredGroupBy: Array.isArray(parsed.requiredGroupBy) ? parsed.requiredGroupBy : [],
                    enumMappings: Array.isArray(parsed.enumMappings) ? parsed.enumMappings : [],
                    existsRules: Array.isArray(parsed.existsRules) ? parsed.existsRules : []
                  };
                  setDraftRuleset(normalized);
                  setErrorMsg('');
                  setStatusMsg(
                    `Loaded ruleset JSON into draft (${normalized.activeFilters.length} active filters, ${normalized.hiddenColumns.length} hidden fields). Click Save Ruleset to persist.`
                  );
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : 'Invalid ruleset JSON.');
                }
              }}
            >
              Apply JSON to Draft
            </button>
            <button
              type="button"
              className={secondaryBtnClass}
              onClick={() => setJsonImportText(JSON.stringify(ruleset, null, 2))}
            >
              Reset to Current Draft
            </button>
          </div>
        </div>
      )}

      {(errorMsg || query.isError) && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2.5 text-xs font-semibold text-danger-ink">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg || getApiErrorMessage(query.error, 'Could not load ruleset.')}</span>
        </div>
      )}

      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-success-line bg-success-soft px-3.5 py-2.5 text-xs font-semibold text-success-ink">
          <Check className="h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* DB Context Viewer / Importer */}
      {showImportBox && (
        <div className="space-y-3 rounded-xl border border-accent-line bg-accent-soft p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={`${baseId}-import`} className="text-xs font-bold text-text-main">
                DB Context
              </label>
              {payload?.domainContext?.trim() && (
                <span className="rounded-full border border-success-line bg-success-soft px-2 py-0.5 text-[11px] font-semibold text-success-ink">
                  Saved ({payload.domainContext.trim().length.toLocaleString()} chars)
                </span>
              )}
            </div>
            <span className="text-[11px] text-text-muted">
              Supports plain-English rules, SQL filters (table.col = 0 / IS NULL), HIDDEN_COLUMNS=..., or DB_CONTEXT blocks.
            </span>
          </div>
          <textarea
            id={`${baseId}-import`}
            rows={7}
            className={`${inputClass} font-mono`}
            placeholder="Paste DB_CONTEXT_PRODUCTS, DB_CONTEXT_ORDERS, HIDDEN_COLUMNS=..., or SQL business rules..."
            value={rawImportText}
            onChange={e => setRawImportText(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={primaryBtnClass}
              disabled={!rawImportText.trim() || parseTextMut.isPending}
              onClick={() => parseTextMut.mutate(true)}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {parseTextMut.isPending ? 'Saving...' : 'Parse & Save Ruleset'}
            </button>
            <button
              type="button"
              className={secondaryBtnClass}
              disabled={!rawImportText.trim() || parseTextMut.isPending}
              onClick={() => parseTextMut.mutate(false)}
            >
              Parse into Draft Only
            </button>
            <button
              type="button"
              className={secondaryBtnClass}
              onClick={() => setShowImportBox(false)}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* 1. Active-Record Filters */}
      <div className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-main">
              1. Active-Record &amp; Soft-Delete Filters ({ruleset.activeFilters.length})
            </h3>
            <p className="text-xs text-text-muted">
              Applied automatically to base/INNER tables in <code className="font-mono">WHERE</code> and to <code className="font-mono">LEFT JOIN</code>ed tables inside <code className="font-mono">ON</code> (preserving unmatched rows).
            </p>
          </div>
        </div>

        {ruleset.activeFilters.length > 0 && (
          <div className="overflow-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-text-muted">
                  <th className="p-1.5 font-semibold">Table</th>
                  <th className="p-1.5 font-semibold">Field</th>
                  <th className="p-1.5 font-semibold">Condition</th>
                  <th className="p-1.5 font-semibold">Skip when joined from</th>
                  <th className="p-1.5 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {ruleset.activeFilters.map((r, idx) => (
                  <tr key={`${r.table}.${r.field}.${idx}`} className="border-t border-card-border">
                    <td className="p-1.5 font-mono font-semibold text-text-main">{r.table}</td>
                    <td className="p-1.5 font-mono text-text-main">{r.field}</td>
                    <td className="p-1.5 font-mono text-text-main">
                      {r.operator === 'isNull'
                        ? 'IS NULL'
                        : r.operator === 'isNotNull'
                          ? 'IS NOT NULL'
                          : `${r.operator} ${JSON.stringify(r.value ?? '')}`}
                    </td>
                    <td className="p-1.5 font-mono text-text-muted">
                      {r.exemptWhenJoinedFrom?.length ? r.exemptWhenJoinedFrom.join(', ') : '—'}
                    </td>
                    <td className="p-1.5 text-right">
                      <button
                        type="button"
                        aria-label={`Remove filter ${r.table}.${r.field}`}
                        className="inline-flex items-center rounded p-1 text-text-muted hover:text-danger-ink cursor-pointer"
                        onClick={() =>
                          updateRuleset(cur => ({
                            ...cur,
                            activeFilters: cur.activeFilters.filter((_, i) => i !== idx)
                          }))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {models.length > 0 && (
          <div className="grid grid-cols-1 gap-2 pt-2 border-t border-card-border sm:grid-cols-6">
            <select
              aria-label="Filter table"
              className={inputClass}
              value={newFilterTable || models[0]?.name || ''}
              onChange={e => {
                setNewFilterTable(e.target.value);
                setNewFilterField(fieldsForTable(e.target.value)[0]?.name || '');
              }}
            >
              {models.map(m => (
                <option key={m.name} value={m.name}>{m.name}</option>
              ))}
            </select>
            <select
              aria-label="Filter field"
              className={inputClass}
              value={newFilterField || fieldsForTable(newFilterTable || models[0]?.name || '')[0]?.name || ''}
              onChange={e => setNewFilterField(e.target.value)}
            >
              {fieldsForTable(newFilterTable || models[0]?.name || '').map(f => (
                <option key={f.name} value={f.name}>{f.name}</option>
              ))}
            </select>
            <select
              aria-label="Filter operator"
              className={inputClass}
              value={newFilterOp}
              onChange={e => setNewFilterOp(e.target.value as ActiveFilterRule['operator'])}
            >
              <option value="equals">= equals</option>
              <option value="notEquals">!= notEquals</option>
              <option value="isNull">IS NULL</option>
              <option value="isNotNull">IS NOT NULL</option>
              <option value="in">IN (comma-list)</option>
            </select>
            <input
              aria-label="Filter value"
              className={inputClass}
              disabled={newFilterOp === 'isNull' || newFilterOp === 'isNotNull'}
              placeholder="Value (e.g. 0, ACTIVE)"
              value={newFilterOp === 'isNull' || newFilterOp === 'isNotNull' ? '' : newFilterVal}
              onChange={e => setNewFilterVal(e.target.value)}
            />
            <input
              aria-label="Exempt parent tables"
              className={inputClass}
              placeholder="Skip if from (e.g. order_items)"
              value={newFilterExempt}
              onChange={e => setNewFilterExempt(e.target.value)}
            />
            <button type="button" className={secondaryBtnClass} onClick={addActiveFilter}>
              <Plus className="h-3.5 w-3.5" /> Add Filter
            </button>
          </div>
        )}

        {(ruleset.existsRules?.length ?? 0) > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-card-border">
            <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
              Cross-Table Availability EXISTS Rules ({ruleset.existsRules?.length ?? 0})
            </div>
            <ul className="space-y-1 text-xs">
              {(ruleset.existsRules ?? []).map((ex: ExistsRule, idx: number) => (
                <li key={`${ex.table}-${ex.targetTable}-${idx}`} className="flex items-center justify-between gap-2 rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5">
                  <span className="font-mono text-text-main">
                    <strong>{ex.table}</strong> requires <strong>{ex.targetTable}</strong> ({ex.conditions.map(c => `${c.field} ${c.operator} ${c.value ?? ''}`).join(' AND ')})
                    {ex.exemptWhenJoinedFrom?.length ? <span className="font-sans text-text-muted"> · skip from {ex.exemptWhenJoinedFrom.join(', ')}</span> : null}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove EXISTS rule ${ex.table} -> ${ex.targetTable}`}
                    className="text-text-muted hover:text-danger-ink cursor-pointer"
                    onClick={() =>
                      updateRuleset(cur => ({
                        ...cur,
                        existsRules: (cur.existsRules ?? []).filter((_, i) => i !== idx)
                      }))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* 2–5. Advanced Rules Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-card-border bg-surface-subtle/60 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
          <span className="font-semibold text-text-main">Rule Summary:</span>
          <span>{ruleset.activeFilters.length} active-row</span>
          <span>·</span>
          <span>{ruleset.hiddenColumns.length} hidden fields</span>
          <span>·</span>
          <span>{ruleset.canonicalColumns.length} preferred metrics</span>
          <span>·</span>
          <span>{ruleset.enumMappings.length} phrase mappings</span>
        </div>
        <button
          type="button"
          aria-expanded={showAdvancedRules}
          onClick={() => setAdvancedOverride(v => !(v ?? technicalMode))}
          className={secondaryBtnClass}
        >
          {showAdvancedRules ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {showAdvancedRules ? 'Hide Advanced Rules' : 'Show Advanced Rules & DB Context'}
        </button>
      </div>

      {/* 2. Canonical & Hidden Columns (Advanced) */}
      {showAdvancedRules && (
      <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-text-main">
            2. Canonical Columns ({ruleset.canonicalColumns.length})
          </h3>
          <p className="text-xs text-text-muted">
            Preferred columns to use (and upgrade during recalibration) over internal/unreliable columns.
          </p>
          {ruleset.canonicalColumns.length > 0 && (
            <ul className="space-y-1.5 text-xs">
              {ruleset.canonicalColumns.map((c: CanonicalColumnRule, idx: number) => (
                <li key={`${c.table}.${c.field}.${idx}`} className="flex items-center justify-between gap-2 rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5">
                  <span className="font-mono text-text-main">
                    <strong>{c.table}.{c.field}</strong>
                    {c.preferredOver ? <span className="text-text-muted"> (replaces {c.preferredOver})</span> : null}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove canonical rule ${c.table}.${c.field}`}
                    className="text-text-muted hover:text-danger-ink cursor-pointer"
                    onClick={() =>
                      updateRuleset(cur => ({
                        ...cur,
                        canonicalColumns: cur.canonicalColumns.filter((_, i) => i !== idx)
                      }))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {models.length > 0 && (
            <div className="grid grid-cols-1 gap-2 pt-2 border-t border-card-border sm:grid-cols-4">
              <select
                aria-label="Canonical table"
                className={inputClass}
                value={newCanonTable || models[0]?.name || ''}
                onChange={e => {
                  setNewCanonTable(e.target.value);
                  setNewCanonField(fieldsForTable(e.target.value)[0]?.name || '');
                }}
              >
                {models.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
              </select>
              <select
                aria-label="Canonical field"
                className={inputClass}
                value={newCanonField || fieldsForTable(newCanonTable || models[0]?.name || '')[0]?.name || ''}
                onChange={e => setNewCanonField(e.target.value)}
              >
                {fieldsForTable(newCanonTable || models[0]?.name || '').map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
              </select>
              <input
                aria-label="Replaces field"
                className={inputClass}
                placeholder="Replaces (e.g. price)"
                value={newCanonOver}
                onChange={e => setNewCanonOver(e.target.value)}
              />
              <button type="button" className={secondaryBtnClass} onClick={addCanonicalCol}>
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          )}
        </div>

        <div className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-main">
              3. Hidden / Internal Columns ({ruleset.hiddenColumns.length})
            </h3>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-text-muted cursor-pointer">
              <input
                type="checkbox"
                checked={applyHiddenOnSave}
                onChange={e => setApplyHiddenOnSave(e.target.checked)}
              />
              Hide in Data Model on Save
            </label>
          </div>
          {ruleset.hiddenColumns.length > 0 && (
            <ul className="max-h-36 space-y-1.5 overflow-auto text-xs">
              {ruleset.hiddenColumns.map((h: HiddenColumnRule, idx: number) => (
                <li key={`${h.table}.${h.field}.${idx}`} className="flex items-center justify-between gap-2 rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5">
                  <span className="font-mono text-text-main">
                    {h.table}.{h.field}
                    {h.reason ? <span className="font-sans text-text-muted"> — {h.reason}</span> : null}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove hidden rule ${h.table}.${h.field}`}
                    className="text-text-muted hover:text-danger-ink cursor-pointer"
                    onClick={() =>
                      updateRuleset(cur => ({
                        ...cur,
                        hiddenColumns: cur.hiddenColumns.filter((_, i) => i !== idx)
                      }))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {models.length > 0 && (
            <div className="grid grid-cols-1 gap-2 pt-2 border-t border-card-border sm:grid-cols-4">
              <select
                aria-label="Hidden table"
                className={inputClass}
                value={newHiddenTable || models[0]?.name || ''}
                onChange={e => {
                  setNewHiddenTable(e.target.value);
                  setNewHiddenField(fieldsForTable(e.target.value)[0]?.name || '');
                }}
              >
                {models.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
              </select>
              <select
                aria-label="Hidden field"
                className={inputClass}
                value={newHiddenField || fieldsForTable(newHiddenTable || models[0]?.name || '')[0]?.name || ''}
                onChange={e => setNewHiddenField(e.target.value)}
              >
                {fieldsForTable(newHiddenTable || models[0]?.name || '').map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
              </select>
              <input
                aria-label="Hide reason"
                className={inputClass}
                placeholder="Reason (optional)"
                value={newHiddenReason}
                onChange={e => setNewHiddenReason(e.target.value)}
              />
              <button type="button" className={secondaryBtnClass} onClick={addHiddenCol}>
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 4. Enum/Tag Mappings & Required Grain */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-text-main">
            4. Exact Tag / Enum Mappings ({ruleset.enumMappings.length})
          </h3>
          {ruleset.enumMappings.length > 0 && (
            <ul className="max-h-32 space-y-1.5 overflow-auto text-xs">
              {ruleset.enumMappings.map((e: EnumMappingRule, idx: number) => (
                <li key={`${e.table}.${e.field}.${e.exactValue}.${idx}`} className="flex items-center justify-between gap-2 rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5">
                  <span>
                    &ldquo;{e.alias}&rdquo; → <code className="font-mono">{e.table}.{e.field} = &apos;{e.exactValue}&apos;</code>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove mapping ${e.exactValue}`}
                    className="text-text-muted hover:text-danger-ink cursor-pointer"
                    onClick={() =>
                      updateRuleset(cur => ({
                        ...cur,
                        enumMappings: cur.enumMappings.filter((_, i) => i !== idx)
                      }))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {models.length > 0 && (
            <div className="grid grid-cols-1 gap-2 pt-2 border-t border-card-border sm:grid-cols-5">
              <select
                aria-label="Mapping table"
                className={inputClass}
                value={newEnumTable || models[0]?.name || ''}
                onChange={e => {
                  setNewEnumTable(e.target.value);
                  setNewEnumField(fieldsForTable(e.target.value)[0]?.name || '');
                }}
              >
                {models.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
              </select>
              <select
                aria-label="Mapping field"
                className={inputClass}
                value={newEnumField || fieldsForTable(newEnumTable || models[0]?.name || '')[0]?.name || ''}
                onChange={e => setNewEnumField(e.target.value)}
              >
                {fieldsForTable(newEnumTable || models[0]?.name || '').map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
              </select>
              <input
                aria-label="Business phrase"
                className={inputClass}
                placeholder="Phrase (e.g. Professional courses)"
                value={newEnumAlias}
                onChange={e => setNewEnumAlias(e.target.value)}
              />
              <input
                aria-label="Exact DB value"
                className={inputClass}
                placeholder="Exact value (e.g. PDP)"
                value={newEnumExact}
                onChange={e => setNewEnumExact(e.target.value)}
              />
              <button type="button" className={secondaryBtnClass} onClick={addEnumMapping}>
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          )}
        </div>

        <div className="space-y-2 rounded-xl border border-card-border bg-surface-subtle p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={`${baseId}-domain-context`} className="text-xs font-bold uppercase tracking-wider text-text-main">
              5. AI Domain Context (DB_CONTEXT)
            </label>
            {ruleset.requiredGroupBy.length > 0 && (
              <span className="text-[11px] font-semibold text-text-muted">
                {ruleset.requiredGroupBy.length} required grain slice(s) tracked
              </span>
            )}
          </div>
          {ruleset.requiredGroupBy.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {ruleset.requiredGroupBy.map((g: RequiredGroupByRule, idx: number) => (
                <span key={`${g.table}.${g.field}.${idx}`} className="inline-flex items-center gap-1 rounded-md border border-card-border bg-card-bg px-2 py-0.5 font-mono text-[11px] text-text-main">
                  {g.table}.{g.field}{g.whenMetricField ? ` (with ${g.whenMetricField})` : ''}
                  <button
                    type="button"
                    aria-label={`Remove grain slice ${g.table}.${g.field}`}
                    className="text-text-muted hover:text-danger-ink cursor-pointer"
                    onClick={() =>
                      updateRuleset(cur => ({
                        ...cur,
                        requiredGroupBy: cur.requiredGroupBy.filter((_, i) => i !== idx)
                      }))
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            id={`${baseId}-domain-context`}
            rows={5}
            className={`${inputClass} font-mono`}
            placeholder="Describe table semantics, join caveats, and business rules for AI Prompt, Semantic Discovery, and Recommendations..."
            value={domainContext}
            onChange={e => setDraftContext(e.target.value)}
          />
        </div>
      </div>
      </div>
      )}

      {/* Few-Click Recalibrate Box */}
      <div className="space-y-3 rounded-xl border border-accent-line bg-surface-subtle p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-text-main">
              Recalibrate {scope === 'dataSource' ? 'Linked Dashboards' : 'This Dashboard'}
            </h3>
            <p className="text-xs text-text-muted">
              Saves any pending ruleset changes, creates a backup layout revision, clears stale caches, upgrades &amp; re-validates saved widgets/reports, and refreshes semantic/AI recommendations in one click.
            </p>
          </div>
          <button
            type="button"
            className={primaryBtnClass}
            disabled={recalibrateMut.isPending || (scope === 'dataSource' && activeDashSelection.length === 0)}
            onClick={() => recalibrateMut.mutate()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${recalibrateMut.isPending ? 'animate-spin' : ''}`} />
            {recalibrateMut.isPending
              ? 'Recalibrating...'
              : scope === 'dataSource'
                ? `Recalibrate ${activeDashSelection.length} Dashboard(s)`
                : 'Recalibrate Dashboard'}
          </button>
        </div>

        {showAdvancedRules && (
        <div className="flex flex-wrap gap-4 text-xs text-text-main">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={updateSavedAssets} onChange={e => setUpdateSavedAssets(e.target.checked)} />
            Upgrade &amp; validate saved widgets/reports
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={refreshSemantics} onChange={e => setRefreshSemantics(e.target.checked)} />
            Refresh Semantic Model
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={regenerateRecommendations} onChange={e => setRegenerateRecommendations(e.target.checked)} />
            Regenerate AI Studio Recommendations
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!regenerateRecommendations}
              checked={regenerateRecommendations && generateDraft}
              onChange={e => setGenerateDraft(e.target.checked)}
            />
            Generate fresh Draft Dashboard
          </label>
        </div>
        )}

        {scope === 'dataSource' && allDashboards.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-card-border text-xs">
            <span className="font-semibold text-text-muted">Target dashboards:</span>
            {allDashboards.map(d => {
              const checked = activeDashSelection.includes(d.id);
              return (
                <label key={d.id} className="inline-flex items-center gap-1.5 rounded-lg border border-card-border bg-card-bg px-2.5 py-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={e => {
                      const next = e.target.checked
                        ? [...activeDashSelection, d.id]
                        : activeDashSelection.filter(id => id !== d.id);
                      setSelectedDashIds(next);
                    }}
                  />
                  <span>{d.name}</span>
                </label>
              );
            })}
          </div>
        )}

        {recalibrateResults && recalibrateResults.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-card-border">
            {recalibrateResults.map(res => (
              <div key={res.dashboardId} className="rounded-lg border border-card-border bg-card-bg p-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-text-main">{res.dashboardName}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-text-muted">
                      Widgets: {res.widgetsValidated}/{res.widgetsScanned} valid ({res.widgetsUpdated} upgraded) · Reports: {res.reportsUpdated} upgraded
                      {res.recommendationsCount !== undefined ? ` · ${res.recommendationsCount} recommendations` : ''}
                      {res.draftGenerated ? ` · Draft: ${res.draftGenerated.pagesCreated} page(s)` : ''}
                    </span>
                    <Link
                      href={`/super-admin/dashboards/${res.dashboardId}/recommendations`}
                      className="font-bold text-accent hover:underline"
                    >
                      Open AI Studio →
                    </Link>
                  </div>
                </div>
                {(res.widgetsFailed.length > 0 || res.reportsFailed.length > 0) && (
                  <div className="flex items-start gap-1.5 rounded border border-warning-line bg-warning-soft px-2.5 py-1.5 text-warning-ink">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <div>
                      {res.widgetsFailed.map(w => (
                        <div key={w.widgetId}>Widget &ldquo;{w.title}&rdquo;: {w.error}</div>
                      ))}
                      {res.reportsFailed.map(r => (
                        <div key={r.reportId}>Report &ldquo;{r.name}&rdquo;: {r.error}</div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
