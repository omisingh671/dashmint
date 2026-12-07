'use client';

import React, { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import api from '@/lib/api';
import {
  DataSourceSummary,
  DashboardSummary,
  AdminUserSummary,
  AuditLogsResponse,
  getApiErrorMessage
} from '@/lib/types';
import {
  Database,
  Server,
  Users,
  Activity,
  Clock,
  Search,
  Plus,
  ArrowRight,
  ExternalLink,
  RefreshCw,
  Layers,
  X
} from 'lucide-react';
import ConnectDatabaseWizard from '@/components/ConnectDatabaseWizard';

export default function SuperAdminMainHub() {
  const router = useRouter();
  const queryClient = useQueryClient();

  const [wizardOpen, setWizardOpen] = useState(false);
  const [quickDashOpen, setQuickDashOpen] = useState(false);
  const [newDashName, setNewDashName] = useState('');
  const [newDashDesc, setNewDashDesc] = useState('');
  const [selectedDsId, setSelectedDsId] = useState('');
  const [autoGenOnCreate, setAutoGenOnCreate] = useState(true);
  const [dashError, setDashError] = useState('');

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const limit = 8;

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(handler);
  }, [search]);

  const { data: dataSources, isLoading: dsl } = useQuery<DataSourceSummary[]>({
    queryKey: ['data-sources'],
    queryFn: () => api.get<DataSourceSummary[]>('/data-sources').then(res => res.data)
  });

  const { data: dashboards, isLoading: dl } = useQuery<DashboardSummary[]>({
    queryKey: ['dashboards'],
    queryFn: () => api.get<DashboardSummary[]>('/dashboards').then(res => res.data)
  });

  const { data: admins, isLoading: al } = useQuery<AdminUserSummary[]>({
    queryKey: ['admins'],
    queryFn: () => api.get<AdminUserSummary[]>('/admins').then(res => res.data)
  });

  const { data: auditLogs, isLoading: ll } = useQuery<AuditLogsResponse>({
    queryKey: ['audit-logs', page, debouncedSearch],
    queryFn: () =>
      api
        .get<AuditLogsResponse>('/audit-logs', {
          params: { page, limit, search: debouncedSearch || undefined }
        })
        .then(res => res.data)
  });

  const createDashboardMutation = useMutation({
    mutationFn: async (payload: { name: string; description?: string; dataSourceId?: string }) => {
      const res = await api.post<{ id: string }>('/dashboards', payload);
      if (autoGenOnCreate && payload.dataSourceId) {
        await api.post(`/dashboards/${res.data.id}/auto-generate`, { replaceExisting: true });
      }
      return res;
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      const goVisual = autoGenOnCreate && !!selectedDsId;
      setQuickDashOpen(false);
      setNewDashName('');
      setNewDashDesc('');
      setSelectedDsId('');
      setDashError('');
      router.push(goVisual ? `/admin/dashboard/${res.data.id}` : `/super-admin/dashboards/${res.data.id}`);
    },
    onError: (err: unknown) => {
      setDashError(getApiErrorMessage(err, 'Failed to create dashboard'));
    }
  });

  const openQuickDashModal = (preselectedDataSourceId = '') => {
    setDashError('');
    setNewDashName('');
    setNewDashDesc('');
    setSelectedDsId(preselectedDataSourceId || dataSources?.[0]?.id || '');
    setQuickDashOpen(true);
  };

  const loading = dsl || dl || al;

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-10 w-64 bg-slate-200 rounded" />
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-4">
          <div className="h-28 bg-slate-200 rounded-2xl" />
          <div className="h-28 bg-slate-200 rounded-2xl" />
          <div className="h-28 bg-slate-200 rounded-2xl" />
          <div className="h-28 bg-slate-200 rounded-2xl" />
        </div>
        <div className="h-64 bg-slate-200 rounded-2xl" />
      </div>
    );
  }

  const stats = [
    {
      name: 'Connected DBs',
      value: dataSources?.length || 0,
      icon: Server,
      color: 'text-emerald-600',
      bg: 'border-emerald-100'
    },
    {
      name: 'Working Dashboards',
      value: dashboards?.length || 0,
      icon: Database,
      color: 'text-indigo-600',
      bg: 'border-indigo-100'
    },
    {
      name: 'Admin Users',
      value: admins?.length || 0,
      icon: Users,
      color: 'text-violet-600',
      bg: 'border-violet-100'
    },
    {
      name: 'Audit Events',
      value: auditLogs?.totalCount || 0,
      icon: Activity,
      color: 'text-amber-600',
      bg: 'border-amber-100'
    }
  ];

  return (
    <div className="space-y-9">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-text-main tracking-tight">Main Control Hub</h1>
          <p className="text-text-muted mt-1 text-sm font-medium">
            Connect multiple MySQL databases and spin up working Power BI-style dashboards from one place.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => openQuickDashModal()}
            className="inline-flex items-center gap-2 rounded-xl bg-white hover:bg-slate-50 border border-card-border px-4 py-2.5 text-xs font-bold text-text-main shadow-sm transition-all cursor-pointer"
          >
            <Plus className="h-4 w-4 text-indigo-600" />
            New Dashboard from DB
          </button>
          <button
            type="button"
            onClick={() => setWizardOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-indigo-600/20 transition-all cursor-pointer"
          >
            <Server className="h-4 w-4" />
            Connect New Database
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.name}
              className={`p-5 rounded-2xl border bg-white flex items-center justify-between shadow-sm ${stat.bg}`}
            >
              <div>
                <p className="text-[11px] font-bold text-text-muted uppercase tracking-wider">{stat.name}</p>
                <h3 className="text-3xl font-black text-text-main mt-2 tracking-tight">{stat.value}</h3>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <Icon className={`h-5 w-5 ${stat.color}`} />
              </div>
            </div>
          );
        })}
      </div>

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-black text-text-main tracking-tight">Connected Databases</h2>
            <p className="text-xs text-text-muted font-medium">
              Each connected database can power one or multiple dashboards without re-entering credentials.
            </p>
          </div>
          <Link
            href="/super-admin/data-sources"
            className="text-xs font-bold text-indigo-600 hover:text-indigo-500 flex items-center gap-1"
          >
            Manage All DBs <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {dataSources && dataSources.length > 0 ? (
            dataSources.map((ds) => (
              <div
                key={ds.id}
                className="bg-white border border-card-border rounded-2xl p-5 shadow-sm hover:border-indigo-200 transition-all flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2.5 bg-emerald-50 text-emerald-600 rounded-xl border border-emerald-100 shrink-0">
                        <Server className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-black text-text-main truncate">{ds.name}</h3>
                        <p className="text-[11px] font-mono text-text-muted truncate">
                          {ds.host}:{ds.port} / <span className="text-emerald-700 font-bold">{ds.database}</span>
                        </p>
                      </div>
                    </div>
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-card-border shrink-0">
                      {ds.domainHint || 'auto'}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 rounded-xl p-2.5 border border-card-border text-xs">
                    <div>
                      <div className="font-black text-text-main">{ds._count?.models ?? 0}</div>
                      <div className="text-[10px] text-text-muted font-semibold">Tables</div>
                    </div>
                    <div className="border-x border-card-border">
                      <div className="font-black text-text-main">{ds._count?.relations ?? 0}</div>
                      <div className="text-[10px] text-text-muted font-semibold">Links</div>
                    </div>
                    <div>
                      <div className="font-black text-indigo-600">{ds._count?.dashboards ?? 0}</div>
                      <div className="text-[10px] text-text-muted font-semibold">Dashboards</div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-card-border">
                  <button
                    type="button"
                    onClick={() => openQuickDashModal(ds.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:text-indigo-700 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 transition-colors cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    New Dashboard
                  </button>

                  <Link
                    href={`/super-admin/data-sources/${ds.id}`}
                    className="inline-flex items-center gap-1 text-xs font-bold text-text-muted hover:text-text-main px-3 py-1.5 rounded-lg border border-card-border hover:bg-slate-50 transition-colors"
                  >
                    Inspect DB
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            ))
          ) : (
            <div className="col-span-full bg-white border border-dashed border-card-border rounded-2xl p-10 text-center space-y-3">
              <Server className="h-8 w-8 text-indigo-500 mx-auto" />
              <p className="text-sm font-bold text-text-main">No databases connected yet</p>
              <p className="text-xs text-text-muted max-w-md mx-auto">
                Click &ldquo;Connect New Database&rdquo; to hook up your Hotel, EdTech, E-Commerce, or custom MySQL database.
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-black text-text-main tracking-tight">Working Dashboards</h2>
            <p className="text-xs text-text-muted font-medium">
              Open a live dashboard portal or configure schema visibility, relations, and reports.
            </p>
          </div>
          <Link
            href="/super-admin/dashboards"
            className="text-xs font-bold text-indigo-600 hover:text-indigo-500 flex items-center gap-1"
          >
            View All <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {dashboards && dashboards.length > 0 ? (
            dashboards.map((dash) => (
              <div
                key={dash.id}
                className="bg-white border border-card-border rounded-2xl p-5 shadow-sm flex flex-col justify-between gap-4 hover:border-slate-300 transition-all"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl border border-indigo-100 shrink-0">
                        <Layers className="h-4.5 w-4.5" />
                      </div>
                      <h3 className="text-sm font-black text-text-main truncate">{dash.name}</h3>
                    </div>
                  </div>
                  <p className="text-xs text-text-muted line-clamp-2 mb-3">
                    {dash.description || 'Dynamic dashboard portal'}
                  </p>
                  <div className="text-[11px] font-mono bg-slate-50 border border-card-border rounded-xl px-3 py-2 flex items-center justify-between">
                    <span className="text-text-muted">Source DB:</span>
                    <span className="font-bold text-text-main truncate max-w-[180px]">
                      {dash.dataSource?.database || dash.connection?.database || 'Not linked'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-card-border">
                  <Link
                    href={`/admin/dashboard/${dash.id}`}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-text-main hover:text-indigo-600 px-3 py-2 rounded-xl border border-card-border hover:bg-slate-50 transition-all"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Portal
                  </Link>
                  <Link
                    href={`/super-admin/dashboards/${dash.id}`}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2 rounded-xl shadow-sm transition-all"
                  >
                    Configure
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            ))
          ) : (
            <div className="col-span-full bg-white border border-dashed border-card-border rounded-2xl p-10 text-center text-xs text-text-muted font-medium">
              No dashboards created yet.
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border border-card-border rounded-2xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-card-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Clock className="h-4.5 w-4.5 text-indigo-600" />
            <h2 className="text-base font-bold text-text-main">Recent System Activity Logs</h2>
          </div>

          <div className="relative w-full sm:w-72">
            <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
              <Search className="h-4 w-4 text-text-muted" />
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-white pl-9 pr-3 py-2 text-xs text-text-main placeholder-slate-400"
              placeholder="Search actions, details, actors..."
            />
          </div>
        </div>

        <div className="overflow-x-auto max-h-[380px]">
          {ll ? (
            <div className="p-8 text-center text-xs text-text-muted flex items-center justify-center gap-2">
              <RefreshCw className="h-4 w-4 animate-spin" /> Loading audit logs...
            </div>
          ) : auditLogs?.data && auditLogs.data.length > 0 ? (
            <table className="min-w-full divide-y divide-card-border">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Timestamp</th>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Action</th>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Details</th>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border bg-white">
                {auditLogs.data.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-5 py-3 text-xs font-mono text-text-muted">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs font-bold">
                      <span className="inline-flex items-center rounded-lg bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[11px] text-indigo-700">
                        {log.action}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-700 max-w-md truncate font-medium">
                      {log.details}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-800 font-semibold">
                      {log.user?.email || 'System'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-8 text-center text-xs text-text-muted font-medium">
              {search ? 'No matching logs found.' : 'No audit logs captured yet.'}
            </div>
          )}
        </div>

        {auditLogs && auditLogs.totalCount > 0 && (
          <div className="border-t border-card-border bg-slate-50 px-5 py-3 flex items-center justify-between text-xs">
            <div className="text-text-muted font-medium">
              Page <span className="font-bold text-text-main">{page}</span> of{' '}
              <span className="font-bold text-text-main">{Math.ceil(auditLogs.totalCount / limit) || 1}</span>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="rounded-lg bg-white border border-card-border px-3 py-1.5 font-bold text-text-muted disabled:opacity-40 cursor-pointer"
              >
                Previous
              </button>
              <button
                onClick={() => setPage(p => Math.min(Math.ceil(auditLogs.totalCount / limit) || 1, p + 1))}
                disabled={page >= (Math.ceil(auditLogs.totalCount / limit) || 1)}
                className="rounded-lg bg-white border border-card-border px-3 py-1.5 font-bold text-text-muted disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      <ConnectDatabaseWizard isOpen={wizardOpen} onClose={() => setWizardOpen(false)} />

      {quickDashOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-card-border rounded-3xl max-w-md w-full p-7 shadow-2xl relative">
            <button
              onClick={() => setQuickDashOpen(false)}
              className="absolute top-5 right-5 text-text-muted hover:text-text-main p-1 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
            <h2 className="text-xl font-bold text-text-main mb-1 tracking-tight">New Dashboard from DB</h2>
            <p className="text-xs text-text-muted mb-5">
              Spin up a new role-specific dashboard backed by any connected database.
            </p>

            {dashError && (
              <div className="mb-4 bg-red-50 border border-red-200 text-red-800 text-xs p-3 rounded-xl">
                {dashError}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                createDashboardMutation.mutate({
                  name: newDashName,
                  description: newDashDesc || undefined,
                  dataSourceId: selectedDsId || undefined
                });
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  Connected Database
                </label>
                <select
                  value={selectedDsId}
                  onChange={(e) => setSelectedDsId(e.target.value)}
                  className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                >
                  <option value="">-- Configure DB Later --</option>
                  {dataSources?.map((ds) => (
                    <option key={ds.id} value={ds.id}>
                      {ds.name} ({ds.database})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  Dashboard Name *
                </label>
                <input
                  type="text"
                  required
                  value={newDashName}
                  onChange={(e) => setNewDashName(e.target.value)}
                  placeholder="e.g. Front Desk Ops / Revenue"
                  className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  Description
                </label>
                <textarea
                  value={newDashDesc}
                  onChange={(e) => setNewDashDesc(e.target.value)}
                  placeholder="Optional description..."
                  className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main h-20 resize-none"
                />
              </div>

              {selectedDsId && (
                <label className="flex items-center gap-2 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoGenOnCreate}
                    onChange={(e) => setAutoGenOnCreate(e.target.checked)}
                    className="h-4 w-4 rounded border-emerald-300 text-emerald-600"
                  />
                  Auto-generate Power BI charts & KPIs immediately
                </label>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setQuickDashOpen(false)}
                  className="rounded-xl bg-white border border-card-border px-4 py-2.5 text-xs font-semibold text-text-muted cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createDashboardMutation.isPending}
                  className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  {createDashboardMutation.isPending ? 'Creating...' : 'Create Dashboard'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
