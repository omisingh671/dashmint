'use client';

import React, { Suspense, useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import Link from 'next/link';
import {
  Database,
  Table,
  ArrowRight,
  Shield,
  Search,
  FileSpreadsheet,
  Layers,
  BarChart3,
  Settings,
  Sparkles,
  Loader2,
  AlertCircle
} from 'lucide-react';
import { formatDisplayName } from '@/lib/utils';
import { DashboardPageModel } from '@/lib/biTypes';
import { SchemaModelMeta, TableRelationMeta, getApiErrorMessage } from '@/lib/types';
import PowerBiCanvas from '@/components/bi/PowerBiCanvas';

interface DashboardDetailResponse {
  id: string;
  name: string;
  canManageDashboard?: boolean;
  description?: string | null;
  connection?: { database?: string } | null;
  dataSource?: {
    database?: string;
    currencySymbol?: string;
    lastSyncedAt?: string | null;
    relations?: TableRelationMeta[];
  } | null;
  models?: SchemaModelMeta[];
  assignments?: Array<{ permissionsJson: string }>;
  canReadDetail?: boolean;
}

export default function DashboardPortalHome() {
  const params = useParams();
  const queryClient = useQueryClient();
  const dashboardId = params.dashboardId as string;
  const [searchQuery, setSearchQuery] = useState('');
  const [showRawTables, setShowRawTables] = useState(false);
  const [autoGenerateError, setAutoGenerateError] = useState('');

  const { data: dashboard, isLoading: dl } = useQuery<DashboardDetailResponse>({
    queryKey: ['dashboard', dashboardId],
    queryFn: () => api.get<DashboardDetailResponse>(`/dashboards/${dashboardId}`).then(res => res.data)
  });

  const { data: pages, isLoading: pl } = useQuery<DashboardPageModel[]>({
    queryKey: ['dashboard-pages', dashboardId],
    queryFn: () => api.get<DashboardPageModel[]>(`/pages/dashboard/${dashboardId}`).then(res => res.data)
  });

  const autoGenerateMutation = useMutation({
    mutationFn: () => api.post(`/dashboards/${dashboardId}/auto-generate`, { replaceExisting: false, asDraft: true }),
    onSuccess: () => {
      setAutoGenerateError('');
      queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      setShowRawTables(false);
    },
    onError: (err: unknown) => {
      setAutoGenerateError(getApiErrorMessage(err, 'Failed to auto-generate visual dashboard'));
    }
  });

  if (dl || pl) {
    return (
      <div className="flex flex-1 items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
      </div>
    );
  }

  const visibleModels = dashboard?.models?.filter(m => m.isVisible) || [];
  const relations = dashboard?.dataSource?.relations || [];
  const filteredModels = visibleModels.filter((model) => {
    const displayName = formatDisplayName(model.displayName || model.name);
    return (
      displayName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      model.name.toLowerCase().includes(searchQuery.toLowerCase())
    );
  });

  const isSuperAdmin = dashboard?.canManageDashboard === true;
  const canReadDetail = isSuperAdmin || dashboard?.canReadDetail !== false;
  let hasExportPermission = isSuperAdmin;
  if (!isSuperAdmin && dashboard?.assignments?.[0]?.permissionsJson) {
    try {
      const perms = JSON.parse(dashboard.assignments[0].permissionsJson) as { export?: boolean };
      hasExportPermission = perms.export === true;
    } catch {
      hasExportPermission = false;
    }
  }

  const hasVisualPages = (pages?.length ?? 0) > 0;
  const dbName = dashboard?.dataSource?.database || dashboard?.connection?.database;

  if (hasVisualPages && (!showRawTables || !canReadDetail) && pages) {
    return (
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center p-12">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
          </div>
        }
      >
        <PowerBiCanvas
          dashboardId={dashboardId}
          dashboardName={dashboard?.name || 'Dashboard'}
          databaseName={dbName}
          lastSyncedAt={dashboard?.dataSource?.lastSyncedAt}
          currencySymbol={dashboard?.dataSource?.currencySymbol || '$'}
          pages={pages}
          models={visibleModels}
          relations={relations}
          canExport={hasExportPermission}
          canReadDetail={canReadDetail}
          isSuperAdmin={isSuperAdmin}
          headerActions={
            <>
              {canReadDetail && <button
                type="button"
                onClick={() => setShowRawTables(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card-bg hover:bg-surface-subtle border border-card-border text-xs font-bold text-text-main shadow-xs cursor-pointer"
              >
                <Table className="h-3.5 w-3.5 text-text-muted" />
                {isSuperAdmin ? `Data Explorer (${visibleModels.length})` : 'Data Explorer'}
              </button>}
              {isSuperAdmin && (
                <Link
                  href={`/super-admin/dashboards/${dashboardId}`}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card-bg hover:bg-surface-subtle border border-card-border text-xs font-bold text-text-main shadow-xs"
                >
                  <Settings className="h-3.5 w-3.5 text-accent" />
                  Dashboard Setup
                </Link>
              )}
            </>
          }
        />
      </Suspense>
    );
  }

  return (
    <div className="flex-1 w-full px-4 sm:px-6 lg:px-12 py-6 sm:py-10 space-y-6 sm:space-y-8 select-none">
      <div className="relative overflow-hidden rounded-3xl bg-linear-to-tr from-inverse to-inverse-hover p-6 sm:p-8 md:p-10 shadow-xl border border-accent/40 text-on-inverse">
        <div className="absolute top-[-50%] right-[-10%] w-87.5 h-87.5 rounded-full bg-accent/10 blur-[100px] pointer-events-none" />
        <div className="absolute bottom-[-20%] left-[10%] w-50 h-50 rounded-full bg-accent/15 blur-[80px] pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 px-3 py-1 bg-accent/20 text-rail-accent rounded-full border border-accent/30 text-xs font-bold font-mono">
              <Database className="h-3.5 w-3.5" />
              Analytics Ready
            </div>
            <h1 className="text-3xl md:text-4xl font-black tracking-tight text-on-inverse leading-tight">
              {dashboard?.name}
            </h1>
            <p className="text-inverse-muted max-w-xl text-sm leading-relaxed font-medium">
              {dashboard?.description || 'Auto-generate an interactive dashboard or explore the records below.'}
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            {!hasVisualPages && isSuperAdmin && visibleModels.length > 0 && (
              <button
                type="button"
                disabled={autoGenerateMutation.isPending}
                onClick={() => autoGenerateMutation.mutate()}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-accent text-on-accent hover:bg-accent-hover font-black text-xs shadow-lg cursor-pointer disabled:opacity-60"
              >
                {autoGenerateMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                {autoGenerateMutation.isPending ? 'Building Charts...' : 'Auto-Generate Power BI Dashboard'}
              </button>
            )}
            {hasVisualPages && (
              <button
                type="button"
                onClick={() => setShowRawTables(false)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-card-bg text-accent-ink font-bold text-xs shadow-lg cursor-pointer hover:bg-accent-soft"
              >
                <BarChart3 className="h-4 w-4" />
                View Interactive Charts
              </button>
            )}
            {isSuperAdmin && (
              <Link
                href={`/super-admin/dashboards/${dashboardId}`}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-accent/30 hover:bg-accent/40 text-on-accent border border-accent-line/30 font-bold text-xs"
              >
                <Settings className="h-4 w-4" />
                Advanced Config
              </Link>
            )}
          </div>
        </div>

        <div className="relative z-10 grid grid-cols-2 sm:grid-cols-3 gap-4 mt-8 pt-6 border-t border-accent/60 text-xs">
          <div className="space-y-1">
            <p className="text-inverse-muted uppercase font-extrabold tracking-widest text-[10px]">Database Name</p>
            <p className="text-base font-bold truncate text-on-inverse">{dbName || '-'}</p>
          </div>
          <div className="space-y-1">
            <p className="text-inverse-muted uppercase font-extrabold tracking-widest text-[10px]">Available Tables</p>
            <p className="text-base font-bold text-on-inverse flex items-center gap-1.5">
              <Layers className="h-4.5 w-4.5 text-rail-accent" />
              {visibleModels.length} visible tables
            </p>
          </div>
          <div className="col-span-2 sm:col-span-1 space-y-1">
            <p className="text-inverse-muted uppercase font-extrabold tracking-widest text-[10px]">Access Permissions</p>
            <p className="text-base font-bold text-on-inverse flex items-center gap-1.5">
              <Shield className="h-4.5 w-4.5 text-rail-accent" />
              {hasExportPermission ? 'Read & Export CSV' : 'Read-Only View'}
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-6 pt-2">
        {autoGenerateError && (
          <div role="alert" className="bg-danger-soft border border-danger-line text-danger-ink rounded-2xl p-4 text-xs font-semibold flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-danger shrink-0" />
              <span>{autoGenerateError}</span>
            </div>
            <button
              type="button"
              disabled={autoGenerateMutation.isPending}
              onClick={() => autoGenerateMutation.mutate()}
              className="px-3 py-1.5 rounded-lg bg-card-bg border border-danger-line font-bold text-danger-ink hover:bg-danger-subtle cursor-pointer disabled:opacity-50"
            >
              Retry Auto-Generate
            </button>
          </div>
        )}
        {!canReadDetail && !hasVisualPages ? (
          <div className="rounded-3xl border border-dashed border-card-border bg-card-bg p-12 text-center space-y-2">
            <p className="text-sm font-bold text-text-main">Dashboard visuals are being prepared</p>
            <p className="text-xs text-text-muted max-w-md mx-auto">
              No published visual pages are live on this dashboard yet. Contact your administrator to publish pages or grant raw table browsing permission.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-black text-text-main tracking-tight">Database Tables List</h2>
                <p className="text-xs text-text-muted mt-1 font-medium">Search or select a table from the connection schema to inspect its rows.</p>
              </div>

              <div className="relative w-full sm:w-80">
                <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none">
                  <Search className="h-4 w-4 text-text-muted" />
                </span>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="block w-full rounded-xl border border-card-border bg-card-bg pl-10 pr-4 py-2.5 text-xs text-text-main placeholder-slate-400 shadow-sm"
                  placeholder="Search tables..."
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-5">
              {filteredModels.length > 0 ? (
                filteredModels.map((model) => (
                  <Link
                    key={model.id}
                    href={`/admin/dashboard/${dashboardId}/${model.name}`}
                    className="bg-card-bg border border-card-border hover:border-accent-line rounded-2xl p-5 flex flex-col justify-between transition-all duration-300 group shadow-sm hover:shadow-md hover:-translate-y-0.5 active:scale-[0.98]"
                  >
                    <div className="space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-xl bg-surface-subtle border border-card-border flex items-center justify-center text-text-muted group-hover:text-accent group-hover:bg-accent-soft group-hover:border-accent-line transition-all">
                          <Table className="h-5 w-5" />
                        </div>
                        <div>
                          <h3 className="text-sm font-black text-text-main group-hover:text-accent transition-colors leading-tight">
                            {formatDisplayName(model.displayName || model.name)}
                          </h3>
                          <p className="text-[10px] text-text-muted font-mono font-medium mt-0.5">
                            Table: {model.name}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="border-t border-card-border/60 mt-4.5 pt-3.5 flex items-center justify-between text-xs text-text-muted font-bold">
                      <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-text-muted group-hover:text-accent transition-colors">
                        <FileSpreadsheet className="h-3.5 w-3.5" />
                        View records
                      </span>
                      <ArrowRight className="h-4.5 w-4.5 text-text-muted group-hover:text-accent group-hover:translate-x-1 transition-all duration-200" />
                    </div>
                  </Link>
                ))
              ) : (
                <div className="col-span-full border border-dashed border-card-border p-16 text-center text-text-muted rounded-3xl font-medium bg-surface-subtle/50">
                  {searchQuery ? 'No tables found matching your search query.' : 'No visible tables configured for this portal connection.'}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
