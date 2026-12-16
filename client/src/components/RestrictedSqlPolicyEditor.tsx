'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, Database, Save, ShieldCheck, Trash2 } from 'lucide-react';
import api from '@/lib/api';
import { getApiErrorMessage, type SchemaModelMeta } from '@/lib/types';

export interface RestrictedSqlStatusResponse {
  configured: boolean;
  source: 'env' | 'database' | 'none';
  envLocked: boolean;
  username?: string;
  views: Record<string, string[]>;
}

interface RestrictedSqlPolicyEditorProps {
  dataSourceId: string;
  models?: SchemaModelMeta[];
  primaryUsername?: string;
  compact?: boolean;
  onSaved?: (status: RestrictedSqlStatusResponse) => void;
  onCleared?: (status: RestrictedSqlStatusResponse) => void;
}

export default function RestrictedSqlPolicyEditor({
  dataSourceId,
  models = [],
  primaryUsername,
  compact = false,
  onSaved,
  onCleared
}: RestrictedSqlPolicyEditorProps) {
  const queryClient = useQueryClient();
  const [sqlPolicyUser, setSqlPolicyUser] = useState('');
  const [sqlPolicyPass, setSqlPolicyPass] = useState('');
  const [sqlPolicyViewsText, setSqlPolicyViewsText] = useState('');
  const [showSchemaPicker, setShowSchemaPicker] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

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

  const parsedViewsMap = useMemo<Record<string, string[]>>(() => {
    try {
      const parsed = JSON.parse(sqlPolicyViewsText || '{}') as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
      }
      return out;
    } catch {
      return {};
    }
  }, [sqlPolicyViewsText]);

  const toggleViewTable = (table: SchemaModelMeta) => {
    const next = { ...parsedViewsMap };
    if (next[table.name]) {
      delete next[table.name];
    } else {
      const cols = table.fields.filter(f => f.isVisible).map(f => f.name);
      next[table.name] = cols.length ? cols : table.fields.slice(0, 8).map(f => f.name);
    }
    setSqlPolicyViewsText(JSON.stringify(next, null, 2));
  };

  const toggleViewColumn = (tableName: string, columnName: string) => {
    const next = { ...parsedViewsMap };
    const current = next[tableName] ?? [];
    if (current.includes(columnName)) {
      const filtered = current.filter(c => c !== columnName);
      if (filtered.length === 0) delete next[tableName];
      else next[tableName] = filtered;
    } else {
      next[tableName] = [...current, columnName];
    }
    setSqlPolicyViewsText(JSON.stringify(next, null, 2));
  };

  const filteredModels = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    const list = models.filter(m => m.isVisible || m.name.toLowerCase().includes('view'));
    const sorted = [...list].sort((a, b) => {
      const aSelected = parsedViewsMap[a.name] ? 1 : 0;
      const bSelected = parsedViewsMap[b.name] ? 1 : 0;
      if (aSelected !== bSelected) return bSelected - aSelected;
      const aView = a.name.toLowerCase().includes('view') || a.name.toLowerCase().startsWith('reporting_') ? 1 : 0;
      const bView = b.name.toLowerCase().includes('view') || b.name.toLowerCase().startsWith('reporting_') ? 1 : 0;
      return bView - aView;
    });
    if (!q) return sorted.slice(0, 24);
    return sorted
      .filter(m => m.name.toLowerCase().includes(q) || m.fields.some(f => f.name.toLowerCase().includes(q)))
      .slice(0, 24);
  }, [models, pickerSearch, parsedViewsMap]);

  const saveSqlPolicyMutation = useMutation({
    mutationFn: async () => {
      let parsedViews: unknown;
      try {
        parsedViews = JSON.parse(sqlPolicyViewsText || '{}');
      } catch {
        throw new Error('Approved views must be valid JSON mapping view names to column arrays.');
      }
      return api
        .put<RestrictedSqlStatusResponse>(`/data-sources/${dataSourceId}/restricted-sql`, {
          username: sqlPolicyUser.trim(),
          ...(sqlPolicyPass ? { password: sqlPolicyPass } : {}),
          views: parsedViews
        })
        .then(res => res.data);
    },
    onSuccess: status => {
      setSqlPolicyPass('');
      queryClient.setQueryData(['data-source-restricted-sql', dataSourceId], status);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['data-source', dataSourceId] });
      setErrorMsg('');
      setStatusMsg('Verified and saved Restricted SQL policy.');
      onSaved?.(status);
    },
    onError: (err: unknown) => {
      setStatusMsg('');
      setErrorMsg(getApiErrorMessage(err, err instanceof Error ? err.message : 'Restricted SQL verification failed.'));
    }
  });

  const clearSqlPolicyMutation = useMutation({
    mutationFn: () =>
      api.delete<RestrictedSqlStatusResponse>(`/data-sources/${dataSourceId}/restricted-sql`).then(res => res.data),
    onSuccess: status => {
      setSqlPolicyUser('');
      setSqlPolicyPass('');
      setSqlPolicyViewsText('');
      queryClient.setQueryData(['data-source-restricted-sql', dataSourceId], status);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setErrorMsg('');
      setStatusMsg('Cleared Restricted SQL policy.');
      onCleared?.(status);
    },
    onError: (err: unknown) => {
      setStatusMsg('');
      setErrorMsg(getApiErrorMessage(err, 'Could not clear Restricted SQL policy.'));
    }
  });

  return (
    <div className={compact ? 'space-y-4' : 'bg-card-bg border border-card-border rounded-2xl p-6 shadow-sm space-y-5'}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-text-main flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-accent" />
            Restricted Custom SQL Policy
          </h2>
          <p className="text-xs text-text-muted mt-1">
            Configure a separate MySQL read-only user granted <code className="font-mono">SELECT</code> only on approved reporting views.
          </p>
        </div>
        <span
          className={`rounded-full border px-3 py-1 text-[11px] font-bold ${
            sqlPolicyQuery.data?.configured
              ? 'border-success-line bg-success-soft text-success-ink'
              : 'border-warning-line bg-warning-soft text-warning-ink'
          }`}
        >
          {sqlPolicyQuery.data?.source === 'env'
            ? 'Active (Server Env)'
            : sqlPolicyQuery.data?.source === 'database'
              ? 'Active (Encrypted DB)'
              : 'Not Configured'}
        </span>
      </div>

      {statusMsg && (
        <div role="status" className="bg-success-soft border border-success-line text-success-ink text-xs p-3 rounded-xl flex items-center gap-2 font-semibold">
          <Check className="h-4 w-4 text-success shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="bg-danger-soft border border-danger-line text-danger-ink text-xs p-3 rounded-xl flex items-center gap-2 font-semibold">
          <AlertCircle className="h-4 w-4 text-danger shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {sqlPolicyQuery.data?.envLocked && (
        <div className="rounded-xl border border-info-line bg-info-soft p-3.5 text-xs text-info-ink">
          This source&apos;s Restricted SQL policy is currently overridden by <code className="font-mono">DASHMINT_RESTRICTED_SQL_SOURCES</code> in server environment configuration.
        </div>
      )}

      <form
        onSubmit={e => {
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
              onChange={e => setSqlPolicyUser(e.target.value)}
              placeholder="e.g. dashmint_reader"
              className="w-full rounded-xl border border-card-border bg-card-bg px-3.5 py-2 text-sm disabled:opacity-50"
            />
            {primaryUsername && (
              <p className="text-[11px] text-text-muted mt-1">
                Must differ from primary sync user (<code className="font-mono">{primaryUsername}</code>).
              </p>
            )}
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
              onChange={e => setSqlPolicyPass(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl border border-card-border bg-card-bg px-3.5 py-2 text-sm disabled:opacity-50"
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider">
              Approved Reporting Views &amp; Columns (JSON) *
            </label>
            {!sqlPolicyQuery.data?.envLocked && (
              <div className="flex flex-wrap items-center gap-2">
                {models.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSchemaPicker(v => !v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-accent-line bg-accent-soft px-2.5 py-1 text-[11px] font-bold text-accent-ink hover:opacity-90 cursor-pointer"
                  >
                    <Database className="h-3 w-3" />
                    {showSchemaPicker ? 'Hide Schema Picker' : 'Pick from Schema'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const sampleView = models[0];
                    const sampleCols = (sampleView?.fields ?? []).filter(f => f.isVisible).slice(0, 5).map(f => f.name);
                    const sampleJson = sampleView
                      ? JSON.stringify(
                          { [`reporting_${sampleView.name}_view`]: sampleCols.length ? sampleCols : ['id', 'created_at'] },
                          null,
                          2
                        )
                      : '{\n  "reporting_orders_view": ["id", "status", "total_amount", "created_at"]\n}';
                    setSqlPolicyViewsText(sampleJson);
                  }}
                  className="rounded-lg border border-card-border bg-surface-subtle px-2.5 py-1 text-[11px] font-semibold text-accent-ink hover:bg-accent-soft cursor-pointer"
                >
                  Insert Example Template
                </button>
              </div>
            )}
          </div>

          {showSchemaPicker && !sqlPolicyQuery.data?.envLocked && (
            <div className="rounded-xl border border-card-border bg-surface-subtle p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="text"
                  value={pickerSearch}
                  onChange={e => setPickerSearch(e.target.value)}
                  placeholder="Filter tables/views or columns to allow..."
                  className="flex-1 min-w-44 rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs"
                />
                <span className="text-[11px] text-text-muted">
                  {Object.keys(parsedViewsMap).length} selected
                </span>
              </div>
              <div className="max-h-52 overflow-y-auto space-y-2 pr-1">
                {filteredModels.map(m => {
                  const selectedCols = parsedViewsMap[m.name];
                  const isChecked = Boolean(selectedCols);
                  return (
                    <div key={m.id} className="rounded-lg border border-card-border bg-card-bg p-2.5 space-y-1.5">
                      <label className="flex items-center justify-between gap-2 cursor-pointer text-xs font-bold text-text-main">
                        <span className="flex items-center gap-2 font-mono">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleViewTable(m)}
                          />
                          {m.name}
                        </span>
                        <span className="text-[10px] font-sans font-semibold text-text-muted">
                          {isChecked ? `${selectedCols.length} col(s) allowed` : `${m.fields.filter(f => f.isVisible).length} cols`}
                        </span>
                      </label>
                      {isChecked && (
                        <div className="flex flex-wrap gap-1 pt-1 border-t border-card-border">
                          {m.fields.filter(f => f.isVisible).map(f => {
                            const colActive = selectedCols.includes(f.name);
                            return (
                              <button
                                key={f.id}
                                type="button"
                                onClick={() => toggleViewColumn(m.name, f.name)}
                                className={`font-mono text-[10px] px-2 py-0.5 rounded border cursor-pointer ${
                                  colActive
                                    ? 'border-accent bg-accent-soft text-accent-ink font-bold'
                                    : 'border-card-border bg-surface-subtle text-text-muted hover:text-text-main'
                                }`}
                              >
                                {colActive ? '✓ ' : '+ '}
                                {f.name}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <textarea
            rows={compact ? 5 : 6}
            required
            disabled={sqlPolicyQuery.data?.envLocked}
            value={sqlPolicyViewsText}
            onChange={e => setSqlPolicyViewsText(e.target.value)}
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
  );
}
