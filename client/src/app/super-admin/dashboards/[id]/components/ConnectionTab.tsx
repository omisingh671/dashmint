'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import api from '@/lib/api';
import { Save, Play, Check, Server, ExternalLink, Activity, AlertTriangle, RefreshCw } from 'lucide-react';
import { getApiErrorMessage } from '@/lib/types';
import { DashboardConfigResponse, useDashboardConfig } from '../DashboardConfigContext';

interface ConnectionTabProps {
  dashboardId: string;
  dashboard?: DashboardConfigResponse;
  refetch: () => void;
}

export default function ConnectionTab({ dashboardId, dashboard, refetch }: ConnectionTabProps) {
  const queryClient = useQueryClient();
  const { setDirtyState } = useDashboardConfig();
  // Connection form states
  const [host, setHost] = useState(() => dashboard?.connection?.host || '');
  const [port, setPort] = useState(() => String(dashboard?.connection?.port || '3306'));
  const [username, setUsername] = useState(() => dashboard?.connection?.username || '');
  const [password, setPassword] = useState('');
  const [database, setDatabase] = useState(() => dashboard?.connection?.database || '');
  const [sslEnabled, setSslEnabled] = useState(() => !!dashboard?.connection?.sslEnabled);

  // Messages
  const [connSuccess, setConnSuccess] = useState('');
  const [connError, setConnError] = useState('');
  const [driftReport, setDriftReport] = useState<{
    checkedAt: string;
    database: string;
    hasDrift: boolean;
    addedTables: string[];
    missingTables: string[];
    addedColumns: Array<{ table: string; field: string; type: string }>;
    missingColumns: Array<{ table: string; field: string }>;
    affectedWidgets: Array<{
      dashboardId: string;
      dashboardName: string;
      pageName: string;
      widgetId: string;
      widgetTitle: string;
      missingRefs: string[];
    }>;
  } | null>(null);

  const resetForm = useCallback(() => {
    setHost(dashboard?.connection?.host || '');
    setPort(String(dashboard?.connection?.port || '3306'));
    setUsername(dashboard?.connection?.username || '');
    setPassword('');
    setDatabase(dashboard?.connection?.database || '');
    setSslEnabled(!!dashboard?.connection?.sslEnabled);
  }, [dashboard]);

  const isDirty =
    host !== (dashboard?.connection?.host || '') ||
    port !== String(dashboard?.connection?.port || '3306') ||
    username !== (dashboard?.connection?.username || '') ||
    database !== (dashboard?.connection?.database || '') ||
    sslEnabled !== !!dashboard?.connection?.sslEnabled ||
    password.length > 0;

  useEffect(() => {
    setDirtyState('connection', isDirty, resetForm);
    return () => setDirtyState('connection', false);
  }, [isDirty, resetForm, setDirtyState]);

  // Mutations
  const saveConnectionMutation = useMutation({
    mutationFn: (conn: {
      host: string;
      port: number;
      username: string;
      password?: string;
      database: string;
      sslEnabled: boolean;
    }) => api.post(`/dashboards/${dashboardId}/connection`, conn),
    onSuccess: () => {
      setConnSuccess('Database connection settings saved successfully.');
      setConnError('');
      setPassword('');
      refetch();
    },
    onError: (err: unknown) => {
      setConnError(getApiErrorMessage(err, 'Failed to save connection credentials'));
      setConnSuccess('');
    }
  });

  const introspectMutation = useMutation({
    mutationFn: () =>
      api.post<{ hiddenSensitiveFields?: Array<{ table: string; field: string }> }>(
        `/dashboards/${dashboardId}/introspect`
      ),
    onSuccess: (res) => {
      const hidden = res.data?.hiddenSensitiveFields || [];
      setConnSuccess(
        hidden.length > 0
          ? `Live introspection sync completed. ${hidden.length} sensitive column(s) (${hidden.slice(0, 3).map(h => `${h.table}.${h.field}`).join(', ')}) were hidden by default — review them in Data Model.`
          : 'Live introspection sync completed successfully. Tables & relations synchronized.'
      );
      setConnError('');
      queryClient.invalidateQueries({ queryKey: ['relations', dashboardId] });
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      refetch();
    },
    onError: (err: unknown) => {
      setConnError(getApiErrorMessage(err, 'Database introspection failed. Verify connection settings.'));
      setConnSuccess('');
    }
  });

  const aiConsentMutation = useMutation({
    mutationFn: (aiExternalConsent: boolean) =>
      api.put(`/dashboards/${dashboardId}/ai-consent`, { aiExternalConsent }),
    onSuccess: (_res, nextValue) => {
      setConnSuccess(
        nextValue
          ? 'External AI schema sharing enabled for this data source.'
          : 'External AI schema sharing disabled. AI Builder will use Instant Local Engine.'
      );
      setConnError('');
      queryClient.invalidateQueries({ queryKey: ['ai-status', dashboardId] });
      refetch();
    },
    onError: (err: unknown) => {
      setConnError(getApiErrorMessage(err, 'Failed to update external AI sharing setting.'));
      setConnSuccess('');
    }
  });

  const driftCheckMutation = useMutation({
    mutationFn: () =>
      api.get(`/dashboards/${dashboardId}/schema-drift`).then(r => r.data),
    onSuccess: (data) => {
      setDriftReport(data);
      setConnError('');
    },
    onError: (err: unknown) => {
      setConnError(getApiErrorMessage(err, 'Could not inspect live database drift.'));
    }
  });

  const siblingDashboards = (dashboard?.dataSource?.dashboards || []).filter(d => d.id !== dashboardId);

  const handleConnectionSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setConnSuccess('');
    setConnError('');
    saveConnectionMutation.mutate({
      host,
      port: parseInt(port),
      username,
      password: password || undefined, // send only if modified
      database,
      sslEnabled
    });
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
      <div className="md:col-span-2 bg-card-bg border border-card-border rounded-2xl p-6.5 shadow-md space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-text-main">Database Credentials</h2>
          {dashboard?.dataSource && (
            <Link
              href={`/super-admin/data-sources/${dashboard.dataSource.id}`}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-accent-ink bg-accent-soft border border-accent-line px-3 py-1.5 rounded-xl hover:bg-accent-subtle transition-colors"
            >
              <Server className="h-3.5 w-3.5" />
              Data Source: {dashboard.dataSource.name}
              <ExternalLink className="h-3 w-3" />
            </Link>
          )}
        </div>
        
        {connSuccess && (
          <div className="bg-success-soft border border-success-line text-success-ink text-sm p-4 rounded-xl flex items-center gap-2.5">
            <Check className="h-4.5 w-4.5 text-success shrink-0" />
            <span className="font-semibold leading-relaxed">{connSuccess}</span>
          </div>
        )}
        {connError && (
          <div className="bg-danger-soft border border-danger-line text-danger-ink text-sm p-4 rounded-xl leading-relaxed">
            {connError}
          </div>
        )}

        <form onSubmit={handleConnectionSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Host Server</label>
            <input
              type="text"
              required
              value={host}
              onChange={(e) => setHost(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main placeholder-slate-400 sm:text-sm"
              placeholder="127.0.0.1"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Port</label>
            <input
              type="number"
              required
              value={port}
              onChange={(e) => setPort(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main placeholder-slate-400 sm:text-sm"
              placeholder="3306"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Database Username</label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main placeholder-slate-400 sm:text-sm"
              placeholder="root"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">
              Password <span className="text-text-muted font-normal lowercase">(skip update if blank)</span>
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main placeholder-slate-400 sm:text-sm"
              placeholder="••••••••"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Database Name</label>
            <input
              type="text"
              required
              value={database}
              onChange={(e) => setDatabase(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main placeholder-slate-400 sm:text-sm"
              placeholder="sales_db"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="inline-flex items-center text-sm font-semibold text-text-muted gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={sslEnabled}
                onChange={(e) => setSslEnabled(e.target.checked)}
                className="h-4.5 w-4.5 rounded border-card-border bg-card-bg text-accent focus:ring-focus"
              />
              Secure SSL Connection Required
            </label>
          </div>

          {dashboard?.dataSource && (
            <div className="sm:col-span-2 rounded-xl border border-card-border bg-surface-subtle p-3.5">
              <label className="flex items-start gap-2.5 text-sm font-semibold text-text-main cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={aiConsentMutation.isPending}
                  checked={!!dashboard.dataSource.aiExternalConsent}
                  onChange={(e) => aiConsentMutation.mutate(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-card-border bg-card-bg text-accent focus:ring-focus"
                />
                <span>
                  Allow external AI schema sharing (Gemini / Groq)
                  <span className="block text-xs font-normal text-text-muted mt-0.5">
                    Sends only visible table/column names, relationships, and sample enum labels. Credentials, raw rows, and hidden sensitive fields are never transmitted.
                  </span>
                </span>
              </label>
            </div>
          )}

          <div className="sm:col-span-2 pt-4 border-t border-card-border flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={saveConnectionMutation.isPending}
              className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-3 text-sm font-bold text-on-accent shadow-md hover:shadow-lg transition-all cursor-pointer disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              Save Settings
            </button>

            <button
              type="button"
              onClick={() => introspectMutation.mutate()}
              disabled={introspectMutation.isPending || !dashboard?.connection}
              className="inline-flex items-center gap-2 rounded-xl border border-accent-line bg-accent-soft hover:bg-accent-subtle active:scale-95 px-5 py-3 text-sm font-bold text-accent-ink shadow-xs hover:shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              {introspectMutation.isPending ? 'Syncing Schema...' : 'Trigger Live Introspection'}
            </button>
          </div>
        </form>
      </div>

      <div className="bg-card-bg rounded-2xl border border-card-border p-6 flex flex-col justify-between shadow-md space-y-5">
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="h-9 w-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center border border-accent-line shrink-0">
              <Activity className="h-4.5 w-4.5" />
            </div>
            {dashboard?.dataSource?.lastSyncedAt && (
              <span className="text-[11px] font-mono text-text-muted">
                Synced {new Date(dashboard.dataSource.lastSyncedAt).toLocaleString()}
              </span>
            )}
          </div>

          <div>
            <h3 className="text-text-main font-bold text-base">Sync &amp; Readiness Status</h3>
            <p className="text-text-muted text-xs leading-relaxed mt-1">
              Verify whether your live MySQL schema has drifted since the last introspection sync.
            </p>
          </div>

          {siblingDashboards.length > 0 && (
            <div className="rounded-xl border border-warning-line bg-warning-soft px-3.5 py-2.5 text-xs text-warning-ink space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Shared Data Source ({siblingDashboards.length + 1} dashboards)
              </div>
              <p className="opacity-90">
                Credential edits affect: {siblingDashboards.map(d => d.name).join(', ')}.
              </p>
            </div>
          )}

          <div className="bg-surface-subtle p-4 rounded-xl border border-card-border text-xs space-y-2">
            <div className="flex justify-between">
              <span className="text-text-muted font-semibold">Tables discovered</span>
              <span className="font-bold text-text-main">{dashboard?.models?.length ?? 0}</span>
            </div>
            <div className="flex justify-between border-t border-card-border pt-2">
              <span className="text-text-muted font-semibold">Relationships</span>
              <span className="font-bold text-text-main">{dashboard?.dataSource?.relations?.length ?? 0}</span>
            </div>
            <div className="flex justify-between border-t border-card-border pt-2">
              <span className="text-text-muted font-semibold">Ruleset rules</span>
              <span className="font-bold text-text-main">{dashboard?.rulesetRuleCount ?? 0}</span>
            </div>
          </div>

          <button
            type="button"
            disabled={driftCheckMutation.isPending || !dashboard?.connection}
            onClick={() => driftCheckMutation.mutate()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-card-border bg-card-bg hover:bg-surface-subtle px-4 py-2.5 text-xs font-bold text-text-main cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-accent ${driftCheckMutation.isPending ? 'animate-spin' : ''}`} />
            {driftCheckMutation.isPending ? 'Checking Live Schema...' : 'Check Schema Drift'}
          </button>

          {driftReport && (
            <div
              className={`rounded-xl border p-3.5 text-xs space-y-2 ${
                driftReport.hasDrift || driftReport.affectedWidgets.length > 0
                  ? 'border-warning-line bg-warning-soft text-warning-ink'
                  : 'border-success-line bg-success-soft text-success-ink'
              }`}
            >
              {!driftReport.hasDrift && driftReport.affectedWidgets.length === 0 ? (
                <div className="font-semibold flex items-center gap-1.5">
                  <Check className="h-4 w-4 shrink-0" />
                  Live schema matches cached metadata. No drift detected.
                </div>
              ) : (
                <>
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Schema drift detected
                  </div>
                  <ul className="space-y-1 text-[11px] list-disc list-inside">
                    {driftReport.addedTables.length > 0 && (
                      <li>{driftReport.addedTables.length} new table(s): {driftReport.addedTables.slice(0, 3).join(', ')}</li>
                    )}
                    {driftReport.missingTables.length > 0 && (
                      <li>{driftReport.missingTables.length} dropped table(s): {driftReport.missingTables.slice(0, 3).join(', ')}</li>
                    )}
                    {driftReport.addedColumns.length > 0 && (
                      <li>{driftReport.addedColumns.length} new column(s) in live DB</li>
                    )}
                    {driftReport.missingColumns.length > 0 && (
                      <li>{driftReport.missingColumns.length} missing column(s): {driftReport.missingColumns.slice(0, 3).map(c => `${c.table}.${c.field}`).join(', ')}</li>
                    )}
                    {driftReport.affectedWidgets.length > 0 && (
                      <li className="font-bold text-danger-ink">
                        {driftReport.affectedWidgets.length} widget(s) reference missing fields
                      </li>
                    )}
                  </ul>
                  <button
                    type="button"
                    disabled={introspectMutation.isPending}
                    onClick={() => introspectMutation.mutate()}
                    className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[11px] font-bold text-on-accent hover:bg-accent-hover cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Re-Sync Schema Now
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-card-border pt-3 flex flex-wrap gap-2 text-xs">
          <Link
            href={`/super-admin/dashboards/${dashboardId}/data-model?section=measures`}
            className="font-bold text-accent hover:underline"
          >
            Rulesets &amp; Measures →
          </Link>
          <span className="text-text-muted">·</span>
          <Link
            href={`/super-admin/dashboards/${dashboardId}/data-model?section=tables`}
            className="font-bold text-text-main hover:underline"
          >
            Visible Tables →
          </Link>
        </div>
      </div>
    </div>
  );
}
