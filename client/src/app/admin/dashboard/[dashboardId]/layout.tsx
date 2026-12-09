'use client';

import React, { useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import api from '@/lib/api';
import Link from 'next/link';
import { Table, Layers, BarChart3, ChevronDown, ChevronRight, Menu, X, Search } from 'lucide-react';
import { formatDisplayName } from '@/lib/utils';
import { SchemaModelMeta } from '@/lib/types';

interface DashboardLayoutData {
  id: string;
  name: string;
  models?: SchemaModelMeta[];
}

interface ReportSummary {
  id: string;
  name: string;
}

export default function DashboardPortalLayout({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const pathname = usePathname();
  const router = useRouter();
  const dashboardId = params.dashboardId as string;
  const [tablesOpen, setTablesOpen] = useState(true);
  const [tableFilter, setTableFilter] = useState('');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const { data: dashboard, isLoading: dl, isError } = useQuery<DashboardLayoutData>({
    queryKey: ['dashboard', dashboardId],
    queryFn: () => api.get<DashboardLayoutData>(`/dashboards/${dashboardId}`).then(res => res.data)
  });

  const { data: reports } = useQuery<ReportSummary[]>({
    queryKey: ['portal-reports', dashboardId],
    queryFn: () => api.get<ReportSummary[]>('/reports', { params: { dashboardId } }).then(res => res.data)
  });

  React.useEffect(() => {
    if (isError) {
      router.push('/admin');
    }
  }, [isError, router]);

  if (dl) {
    return (
      <div className="flex flex-1 items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
      </div>
    );
  }

  const visibleModels = dashboard?.models?.filter(m => m.isVisible) || [];

  const isReportRoute = pathname.includes('/report/');
  const isOverviewRoute = pathname === `/admin/dashboard/${dashboardId}`;
  const activeTableName =
    !isOverviewRoute && !isReportRoute && pathname.startsWith(`/admin/dashboard/${dashboardId}/`)
      ? pathname.substring(`/admin/dashboard/${dashboardId}/`.length)
      : null;

  const renderSidebarContent = (onNavigate?: () => void) => (
    <>
      <div className="mb-6 pb-4 border-b border-sidebar-border">
        <Link
          href="/admin"
          onClick={onNavigate}
          className="text-xs font-bold text-text-muted uppercase hover:text-indigo-600 tracking-widest flex items-center gap-1.5 mb-2 transition-colors"
        >
          &larr; Back to Portals
        </Link>
        <h1 className="text-base font-extrabold text-text-main tracking-tight truncate mt-1" title={dashboard?.name}>
          {dashboard?.name}
        </h1>
      </div>

      <div className="space-y-6 flex-1">
        {/* Visual Dashboard Overview */}
        <div className="space-y-1.5">
          <span className="block text-[10px] font-bold text-text-muted uppercase tracking-widest mb-2 font-mono">
            Dashboard
          </span>

          <Link
            href={`/admin/dashboard/${dashboardId}`}
            onClick={onNavigate}
            className={`flex items-center justify-between gap-3 px-4 py-2.5 text-xs font-bold rounded-xl transition-all duration-200 border group ${
              isOverviewRoute
                ? 'bg-linear-to-r from-indigo-600 to-indigo-500 text-white shadow-md shadow-indigo-600/10 border-indigo-500/20'
                : 'text-text-muted hover:bg-slate-200/50 hover:text-text-main border-transparent'
            }`}
          >
            <div className="flex items-center gap-2 truncate">
              <BarChart3
                className={`h-4 w-4 shrink-0 transition-all ${
                  isOverviewRoute ? 'text-white opacity-90' : 'text-indigo-500 opacity-70 group-hover:opacity-100'
                }`}
              />
              <span>Overview</span>
            </div>
          </Link>
        </div>

        {/* Reports Section (Placed ABOVE Raw Tables so Admins find curated reports first) */}
        <div className="space-y-1.5">
          <span className="block text-[10px] font-bold text-text-muted uppercase tracking-widest mb-2 font-mono">
            Custom Reports ({reports?.length || 0})
          </span>

          {reports && reports.length > 0 ? (
            <div className="space-y-1">
              {reports.map((report) => {
                const reportUrl = `/admin/dashboard/${dashboardId}/report/${report.id}`;
                const isReportActive = pathname === reportUrl;
                return (
                  <Link
                    key={report.id}
                    href={reportUrl}
                    onClick={onNavigate}
                    className={`flex items-center gap-2 px-3 py-2.5 text-xs font-semibold rounded-xl transition-all border ${
                      isReportActive
                        ? 'bg-indigo-50 border-indigo-100 text-indigo-700 font-bold'
                        : 'text-text-muted hover:bg-slate-200/50 hover:text-text-main border-transparent'
                    }`}
                  >
                    <Layers className={`h-3.5 w-3.5 shrink-0 ${isReportActive ? 'text-indigo-600' : 'text-slate-400'}`} />
                    <span className="truncate" title={report.name}>
                      {report.name}
                    </span>
                  </Link>
                );
              })}
            </div>
          ) : (
            <p className="text-[10px] text-text-muted italic px-3 py-2 font-medium">No assigned reports.</p>
          )}
        </div>

        {/* Tables Section (with instant search filter for large DBs) */}
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setTablesOpen(prev => !prev)}
            className="w-full flex items-center justify-between text-[10px] font-bold text-text-muted uppercase tracking-widest font-mono cursor-pointer hover:text-text-main"
          >
            <span>Database Tables ({visibleModels.length})</span>
            {tablesOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>

          {tablesOpen && (
            <div className="space-y-1.5">
              {visibleModels.length > 8 && (
                <div className="relative">
                  <Search className="h-3 w-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={tableFilter}
                    onChange={(e) => setTableFilter(e.target.value)}
                    placeholder="Filter tables..."
                    className="w-full pl-7 pr-2.5 py-1.5 rounded-lg border border-card-border bg-white text-[11px] text-text-main placeholder:text-slate-400"
                  />
                </div>
              )}
              <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
                {visibleModels
                  .filter(m => {
                    const q = tableFilter.trim().toLowerCase();
                    if (!q) return true;
                    return m.name.toLowerCase().includes(q) || (m.displayName || '').toLowerCase().includes(q);
                  })
                  .map((model) => {
                    const tableUrl = `/admin/dashboard/${dashboardId}/${model.name}`;
                    const isActive = activeTableName === model.name;
                    return (
                      <Link
                        key={model.id}
                        href={tableUrl}
                        onClick={onNavigate}
                        className={`flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-xl transition-all border ${
                          isActive
                            ? 'bg-indigo-50 border-indigo-100 text-indigo-700 font-bold'
                            : 'text-text-muted hover:bg-slate-200/50 hover:text-text-main border-transparent'
                        }`}
                      >
                        <Table className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-indigo-600' : 'text-slate-400'}`} />
                        <span className="truncate">{formatDisplayName(model.displayName || model.name)}</span>
                      </Link>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 min-w-0">
      {/* Mobile/Tablet Portal Navigation Bar */}
      <div className="flex lg:hidden items-center justify-between gap-3 px-4 py-2.5 bg-sidebar-bg border-b border-sidebar-border shrink-0">
        <button
          type="button"
          onClick={() => setMobileDrawerOpen(true)}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white border border-card-border text-xs font-bold text-text-main shadow-xs cursor-pointer shrink-0"
        >
          <Menu className="h-3.5 w-3.5 text-indigo-600" />
          <span>Tables &amp; Reports</span>
        </button>
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-extrabold text-text-main truncate">{dashboard?.name}</span>
          <Link
            href="/admin"
            className="text-[11px] font-bold text-indigo-600 hover:text-indigo-500 whitespace-nowrap shrink-0"
          >
            Portals
          </Link>
        </div>
      </div>

      {/* Mobile Slide-Over Drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[82vw] bg-sidebar-bg border-r border-sidebar-border flex flex-col p-5 overflow-y-auto h-full shadow-2xl">
            <div className="flex items-center justify-end mb-2 shrink-0">
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Close portal menu"
                className="p-2 rounded-xl text-text-muted hover:text-text-main hover:bg-slate-200/60 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderSidebarContent(() => setMobileDrawerOpen(false))}
          </aside>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-68 border-r border-sidebar-border bg-sidebar-bg flex-col p-6 overflow-y-auto shrink-0 select-none z-10">
        {renderSidebarContent()}
      </aside>

      {/* Main Screen Viewport */}
      <main className="flex-1 overflow-y-auto flex flex-col min-w-0 w-full bg-bg-main">
        {children}
      </main>
    </div>
  );
}
