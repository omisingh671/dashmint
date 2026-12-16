'use client';

import React, { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import api, { API_BASE_URL } from '@/lib/api';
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
  Download,
  X
} from 'lucide-react';
import ConnectDatabaseWizard from '@/components/ConnectDatabaseWizard';
import CardSliderSection from '@/components/CardSliderSection';
import PaginationBar from '@/components/PaginationBar';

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
  const [createdQuickDash, setCreatedQuickDash] = useState<{ id: string; name: string } | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [exportingLogs, setExportingLogs] = useState(false);
  const [page, setPage] = useState(1);
  const limit = 8;

  const handleExportAuditCsv = async () => {
    setExportingLogs(true);
    try {
      const qs = new URLSearchParams({ csvFormat: 'spreadsheet' });
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (actionFilter !== 'ALL') qs.set('action', actionFilter);
      const res = await fetch(`${API_BASE_URL}/audit-logs/export?${qs.toString()}`, {
        credentials: 'include'
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'dashmint_audit_logs.csv';
      link.click();
      URL.revokeObjectURL(url);
    } finally {
      setExportingLogs(false);
    }
  };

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
    queryKey: ['audit-logs', page, debouncedSearch, actionFilter],
    queryFn: () =>
      api
        .get<AuditLogsResponse>('/audit-logs', {
          params: {
            page,
            limit,
            search: debouncedSearch || undefined,
            action: actionFilter !== 'ALL' ? actionFilter : undefined
          }
        })
        .then(res => res.data)
  });

  const createDashboardMutation = useMutation({
    mutationFn: async (payload: { name: string; description?: string; dataSourceId?: string }) => {
      let dash = createdQuickDash;
      if (!dash) {
        const res = await api.post<{ id: string }>('/dashboards', payload);
        dash = { id: res.data.id, name: payload.name.trim() };
        setCreatedQuickDash(dash);
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      }
      if (autoGenOnCreate && payload.dataSourceId) {
        await api.post(`/dashboards/${dash.id}/auto-generate`, { replaceExisting: true, asDraft: true });
      }
      return dash.id;
    },
    onSuccess: (dashId) => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      const goVisual = autoGenOnCreate && !!selectedDsId;
      setQuickDashOpen(false);
      setNewDashName('');
      setNewDashDesc('');
      setSelectedDsId('');
      setCreatedQuickDash(null);
      setDashError('');
      router.push(goVisual ? `/admin/dashboard/${dashId}` : `/super-admin/dashboards/${dashId}`);
    },
    onError: (err: unknown) => {
      setDashError(getApiErrorMessage(err, 'Failed to create dashboard'));
    }
  });

  const openQuickDashModal = (preselectedDataSourceId = '') => {
    setDashError('');
    setCreatedQuickDash(null);
    setNewDashName('');
    setNewDashDesc('');
    setSelectedDsId(preselectedDataSourceId || dataSources?.[0]?.id || '');
    setQuickDashOpen(true);
  };

  const loading = dsl || dl || al;

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-10 w-64 bg-surface-hover rounded" />
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-4">
          <div className="h-28 bg-surface-hover rounded-2xl" />
          <div className="h-28 bg-surface-hover rounded-2xl" />
          <div className="h-28 bg-surface-hover rounded-2xl" />
          <div className="h-28 bg-surface-hover rounded-2xl" />
        </div>
        <div className="h-64 bg-surface-hover rounded-2xl" />
      </div>
    );
  }

  const stats = [
    {
      name: 'Connected DBs',
      value: dataSources?.length || 0,
      icon: Server,
      color: 'text-success',
      bg: 'border-success-line'
    },
    {
      name: 'Working Dashboards',
      value: dashboards?.length || 0,
      icon: Database,
      color: 'text-accent',
      bg: 'border-accent-line'
    },
    {
      name: 'Admin Users',
      value: admins?.length || 0,
      icon: Users,
      color: 'text-accent',
      bg: 'border-accent-line'
    },
    {
      name: 'Audit Events',
      value: auditLogs?.totalCount || 0,
      icon: Activity,
      color: 'text-warning',
      bg: 'border-warning-line'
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
            className="inline-flex items-center gap-2 rounded-xl bg-card-bg hover:bg-surface-subtle border border-card-border px-4 py-2.5 text-xs font-bold text-text-main shadow-sm transition-all cursor-pointer"
          >
            <Plus className="h-4 w-4 text-accent" />
            New Dashboard from DB
          </button>
          <button
            type="button"
            onClick={() => setWizardOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-2.5 text-xs font-bold text-on-accent shadow-lg shadow-accent/20 transition-all cursor-pointer"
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
              className={`p-5 rounded-2xl border bg-card-bg flex items-center justify-between shadow-sm ${stat.bg}`}
            >
              <div>
                <p className="text-[11px] font-bold text-text-muted uppercase tracking-wider">{stat.name}</p>
                <h3 className="text-3xl font-black text-text-main mt-2 tracking-tight">{stat.value}</h3>
              </div>
              <div className="p-3 rounded-xl bg-surface-subtle border border-card-border">
                <Icon className={`h-5 w-5 ${stat.color}`} />
              </div>
            </div>
          );
        })}
      </div>

      <CardSliderSection
        title="Connected Databases"
        subtitle="Each connected database can power one or multiple dashboards without re-entering credentials."
        viewAllHref="/super-admin/data-sources"
        viewAllLabel="Manage All DBs"
        items={dataSources || []}
        getKey={(ds) => ds.id}
        emptyState={
          <div className="bg-card-bg border border-dashed border-card-border rounded-2xl p-10 text-center space-y-3">
            <Server className="h-8 w-8 text-accent mx-auto" />
            <p className="text-sm font-bold text-text-main">No databases connected yet</p>
            <p className="text-xs text-text-muted max-w-md mx-auto">
              Click &ldquo;Connect New Database&rdquo; to hook up your Hotel, EdTech, E-Commerce, or custom MySQL database.
            </p>
          </div>
        }
        renderCard={(ds) => (
          <div className="h-full bg-card-bg border border-card-border rounded-2xl p-5 shadow-sm hover:border-accent-line transition-all flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="p-2.5 bg-success-soft text-success rounded-xl border border-success-line shrink-0">
                    <Server className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-black text-text-main truncate">{ds.name}</h3>
                    <p className="text-[11px] font-mono text-text-muted truncate">
                      {ds.host}:{ds.port} / <span className="text-success-ink font-bold">{ds.database}</span>
                    </p>
                  </div>
                </div>
                <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-surface-hover text-text-muted border border-card-border shrink-0">
                  {ds.domainHint || 'auto'}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center bg-surface-subtle rounded-xl p-2.5 border border-card-border text-xs">
                <div>
                  <div className="font-black text-text-main">{ds._count?.models ?? 0}</div>
                  <div className="text-[10px] text-text-muted font-semibold">Tables</div>
                </div>
                <div className="border-x border-card-border">
                  <div className="font-black text-text-main">{ds._count?.relations ?? 0}</div>
                  <div className="text-[10px] text-text-muted font-semibold">Links</div>
                </div>
                <div>
                  <div className="font-black text-accent">{ds._count?.dashboards ?? 0}</div>
                  <div className="text-[10px] text-text-muted font-semibold">Dashboards</div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-card-border">
              <button
                type="button"
                onClick={() => openQuickDashModal(ds.id)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-accent hover:text-accent-ink px-3 py-1.5 rounded-lg bg-accent-soft hover:bg-accent-subtle transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                New Dashboard
              </button>

              <Link
                href={`/super-admin/data-sources/${ds.id}`}
                className="inline-flex items-center gap-1 text-xs font-bold text-text-muted hover:text-text-main px-3 py-1.5 rounded-lg border border-card-border hover:bg-surface-subtle transition-colors"
              >
                Inspect DB
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        )}
      />

      <CardSliderSection
        title="Working Dashboards"
        subtitle="Open a live dashboard portal or configure schema visibility, relations, and reports."
        viewAllHref="/super-admin/dashboards"
        viewAllLabel="View All"
        items={dashboards || []}
        getKey={(dash) => dash.id}
        emptyState={
          <div className="bg-card-bg border border-dashed border-card-border rounded-2xl p-10 text-center text-xs text-text-muted font-medium">
            No dashboards created yet.
          </div>
        }
        renderCard={(dash) => (
          <div className="h-full bg-card-bg border border-card-border rounded-2xl p-5 shadow-sm flex flex-col justify-between gap-4 hover:border-line-strong transition-all">
            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-2.5 bg-accent-soft text-accent rounded-xl border border-accent-line shrink-0">
                    <Layers className="h-4.5 w-4.5" />
                  </div>
                  <h3 className="text-sm font-black text-text-main truncate">{dash.name}</h3>
                </div>
              </div>
              <p className="text-xs text-text-muted line-clamp-2 mb-3">
                {dash.description || 'Dynamic dashboard portal'}
              </p>
              <div className="text-[11px] font-mono bg-surface-subtle border border-card-border rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                <span className="text-text-muted shrink-0">Source DB:</span>
                <span className="font-bold text-text-main truncate">
                  {dash.dataSource?.database || dash.connection?.database || 'Not linked'}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-3 border-t border-card-border">
              <Link
                href={`/admin/dashboard/${dash.id}`}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-text-main hover:text-accent px-3 py-2 rounded-xl border border-card-border hover:bg-surface-subtle transition-all"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Portal
              </Link>
              <Link
                href={`/super-admin/dashboards/${dash.id}`}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-on-accent bg-accent hover:bg-accent-hover px-3.5 py-2 rounded-xl shadow-sm transition-all"
              >
                Configure
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        )}
      />

      <div className="bg-card-bg border border-card-border rounded-2xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-card-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Clock className="h-4.5 w-4.5 text-accent" />
            <h2 className="text-base font-bold text-text-main">Recent System Activity Logs</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter logs by action"
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-bold text-text-main cursor-pointer"
            >
              <option value="ALL">All Actions</option>
              {(auditLogs?.actions || []).map((act) => (
                <option key={act} value={act}>
                  {act}
                </option>
              ))}
            </select>

            <div className="relative w-full sm:w-64">
              <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
                <Search className="h-4 w-4 text-text-muted" />
              </span>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="block w-full rounded-xl border border-card-border bg-card-bg pl-9 pr-3 py-2 text-xs text-text-main placeholder-slate-400"
                placeholder="Search actions, details, actors..."
              />
            </div>

            <button
              type="button"
              disabled={exportingLogs}
              onClick={() => void handleExportAuditCsv()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-card-border bg-surface-subtle hover:bg-surface-hover px-3 py-2 text-xs font-bold text-text-main cursor-pointer disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5 text-accent" />
              {exportingLogs ? 'Exporting...' : 'Export CSV'}
            </button>

            <Link
              href="/super-admin/audit-logs"
              className="inline-flex items-center gap-1 rounded-xl border border-accent-line bg-accent-soft px-3 py-2 text-xs font-bold text-accent-ink hover:bg-accent hover:text-on-accent transition-colors"
            >
              View All Logs
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="overflow-x-auto">
          {ll ? (
            <div className="p-8 text-center text-xs text-text-muted flex items-center justify-center gap-2">
              <RefreshCw className="h-4 w-4 animate-spin" /> Loading audit logs...
            </div>
          ) : auditLogs?.data && auditLogs.data.length > 0 ? (
            <table className="min-w-full divide-y divide-card-border">
              <thead className="bg-surface-subtle">
                <tr>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Timestamp</th>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Action</th>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Details</th>
                  <th className="px-5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-muted">Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border bg-card-bg">
                {auditLogs.data.map((log) => (
                  <tr key={log.id} className="hover:bg-surface-subtle">
                    <td className="whitespace-nowrap px-5 py-3 text-xs font-mono text-text-muted">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs font-bold">
                      <span className="inline-flex items-center rounded-lg bg-accent-soft border border-accent-line px-2 py-0.5 text-[11px] text-accent-ink">
                        {log.action}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-xs text-text-main max-w-md truncate font-medium">
                      {log.details}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-text-main font-semibold">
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
          <PaginationBar
            page={page}
            totalPages={Math.ceil(auditLogs.totalCount / limit) || 1}
            totalCount={auditLogs.totalCount}
            compact
            onPageChange={setPage}
          />
        )}
      </div>

      <ConnectDatabaseWizard isOpen={wizardOpen} onClose={() => setWizardOpen(false)} />

      {quickDashOpen && (
        <div className="fixed inset-0 bg-scrim/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-card-bg border border-card-border rounded-3xl max-w-md w-full p-7 shadow-2xl relative">
            <button
              onClick={() => setQuickDashOpen(false)}
              className="absolute top-5 right-5 text-text-muted hover:text-text-main p-1 hover:bg-surface-hover rounded-lg cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
            <h2 className="text-xl font-bold text-text-main mb-1 tracking-tight">New Dashboard from DB</h2>
            <p className="text-xs text-text-muted mb-5">
              Spin up a new role-specific dashboard backed by any connected database.
            </p>

            {dashError && (
              <div className="mb-4 bg-danger-soft border border-danger-line text-danger-ink text-xs p-3 rounded-xl space-y-2">
                <p>{dashError}</p>
                {createdQuickDash && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Link
                      href={`/super-admin/dashboards/${createdQuickDash.id}`}
                      onClick={() => setQuickDashOpen(false)}
                      className="px-2.5 py-1 rounded-lg bg-card-bg border border-danger-line font-bold text-danger-ink hover:bg-danger-subtle"
                    >
                      Open Settings
                    </Link>
                    <Link
                      href={`/admin/dashboard/${createdQuickDash.id}`}
                      onClick={() => setQuickDashOpen(false)}
                      className="px-2.5 py-1 rounded-lg bg-card-bg border border-danger-line font-bold text-danger-ink hover:bg-danger-subtle"
                    >
                      Open Without Visuals
                    </Link>
                  </div>
                )}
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
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-3.5 text-sm text-text-main"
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
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-3.5 text-sm text-text-main"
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
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-3.5 text-sm text-text-main h-20 resize-none"
                />
              </div>

              {selectedDsId && (
                <label className="flex items-center gap-2 text-xs font-bold text-success-ink bg-success-soft border border-success-line rounded-xl px-3 py-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoGenOnCreate}
                    onChange={(e) => setAutoGenOnCreate(e.target.checked)}
                    className="h-4 w-4 rounded border-success-line text-success"
                  />
                  Auto-generate Power BI charts & KPIs immediately
                </label>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setQuickDashOpen(false)}
                  className="rounded-xl bg-card-bg border border-card-border px-4 py-2.5 text-xs font-semibold text-text-muted cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createDashboardMutation.isPending}
                  className="rounded-xl bg-accent hover:bg-accent-hover px-5 py-2.5 text-xs font-bold text-on-accent cursor-pointer disabled:opacity-50"
                >
                  {createDashboardMutation.isPending
                    ? 'Creating...'
                    : createdQuickDash
                      ? 'Retry Visual Generation'
                      : 'Create Dashboard'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
