'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import api from '@/lib/api';
import { Save, Play, Settings, Check, Server, ExternalLink } from 'lucide-react';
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
              className="inline-flex items-center gap-2 rounded-xl bg-success hover:bg-success-ink active:scale-95 px-5 py-3 text-sm font-bold text-success-on shadow-md hover:shadow-lg transition-all cursor-pointer disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              {introspectMutation.isPending ? 'Syncing Schema...' : 'Trigger Live Introspection'}
            </button>
          </div>
        </form>
      </div>

      <div className="bg-card-bg rounded-2xl border border-card-border p-6 flex flex-col justify-between shadow-md">
        <div>
          <div className="h-9 w-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center mb-4 border border-accent-line">
            <Settings className="h-4.5 w-4.5" />
          </div>
          <h3 className="text-text-main font-bold text-base mb-2">Dev Sandboxing Note</h3>
          <p className="text-text-muted text-xs leading-relaxed mb-4">
            Use the mock customer database provided by your local MySQL installation to test dashboard generation.
          </p>
          <div className="bg-surface-subtle p-4 rounded-xl border border-card-border font-mono text-[11px] text-text-muted space-y-2">
            <div><span className="text-text-muted uppercase tracking-widest text-[9px] block">Host:</span><span className="text-accent font-bold">127.0.0.1</span></div>
            <div className="border-t border-card-border pt-1.5"><span className="text-text-muted uppercase tracking-widest text-[9px] block">Port:</span><span className="text-accent font-bold">3306</span></div>
            <div className="border-t border-card-border pt-1.5"><span className="text-text-muted uppercase tracking-widest text-[9px] block">User:</span><span className="text-accent font-bold">YOUR_USER</span></div>
            <div className="border-t border-card-border pt-1.5"><span className="text-text-muted uppercase tracking-widest text-[9px] block">Database:</span><span className="text-success-ink font-bold">dashmint_customer</span></div>
          </div>
        </div>
      </div>
    </div>
  );
}
