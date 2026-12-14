'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { ArrowRight, Database, FileText, Search } from 'lucide-react';
import api from '@/lib/api';
import { DashboardSummary } from '@/lib/types';
import type { AssignedReport } from '@/components/ReportViewer';

export default function AdminOverview() {
  const [search, setSearch] = useState('');
  const dashboardsQuery = useQuery<DashboardSummary[]>({
    queryKey: ['assigned-dashboards'],
    queryFn: () => api.get<DashboardSummary[]>('/dashboards').then(res => res.data)
  });
  const reportsQuery = useQuery<AssignedReport[]>({
    queryKey: ['assigned-reports'],
    queryFn: () => api.get<AssignedReport[]>('/reports').then(res => res.data)
  });
  const dashboards = dashboardsQuery.data || [];
  const reports = reportsQuery.data || [];
  const dashboardIds = new Set(dashboards.map(dashboard => dashboard.id));
  const standaloneReports = reports.filter(report => !dashboardIds.has(report.dashboardId));
  const showSearch = dashboards.length + standaloneReports.length > 4;
  const q = search.trim().toLowerCase();
  const filteredDashboards = q
    ? dashboards.filter(d =>
        `${d.name} ${d.description || ''}`.toLowerCase().includes(q)
      )
    : dashboards;
  const filteredStandaloneReports = q
    ? standaloneReports.filter(r => r.name.toLowerCase().includes(q))
    : standaloneReports;

  if (dashboardsQuery.isPending || reportsQuery.isPending) {
    return (
      <div role="status" aria-label="Loading dashboards and reports" className="flex flex-1 items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
      </div>
    );
  }

  const cardClass = 'space-y-4 rounded-2xl border border-card-border bg-card-bg p-5 shadow-sm sm:p-6';

  return (
    <div className="flex-1 space-y-6 p-4 sm:p-8 lg:p-12">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-black tracking-tight text-text-main sm:text-3xl">Your dashboards and reports</h1>
        {showSearch && (
          <div className="relative sm:w-80">
            <Search aria-hidden="true" className="h-4 w-4 text-text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="Filter dashboards and reports"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search dashboards and reports..."
              className="w-full rounded-xl border border-card-border bg-card-bg pl-10 pr-3.5 py-2 text-xs text-text-main shadow-xs"
            />
          </div>
        )}
      </div>
      {(dashboardsQuery.isError || reportsQuery.isError) && (
        <p role="alert" className="text-sm text-danger-ink">Some assignments could not be loaded. Refresh the page to try again.</p>
      )}
      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {filteredDashboards.map(dashboard => (
          <article key={dashboard.id} className={cardClass}>
            <div className="flex items-start gap-3">
              <Database aria-hidden="true" className="h-10 w-10 shrink-0 rounded-xl bg-accent-soft p-2.5 text-accent" />
              <div className="min-w-0">
                <h2 className="wrap-break-word font-bold leading-tight text-text-main">{dashboard.name}</h2>
                {dashboard.description && <p className="mt-1 text-sm text-text-muted">{dashboard.description}</p>}
              </div>
            </div>
            <Link
              href={`/admin/dashboard/${dashboard.id}`}
              aria-label={`Open dashboard: ${dashboard.name}`}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm font-bold text-on-accent hover:bg-accent-hover"
            >
              Open dashboard <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          </article>
        ))}
        {filteredStandaloneReports.length > 0 && (
          <article className={cardClass}>
            <div className="flex items-center gap-3">
              <FileText aria-hidden="true" className="h-10 w-10 shrink-0 rounded-xl bg-accent-soft p-2.5 text-accent" />
              <h2 className="font-bold text-text-main">Reports shared with you</h2>
            </div>
            <ul className="space-y-1 border-t border-card-border pt-3">
              {filteredStandaloneReports.map(report => (
                <li key={report.id}>
                  <Link
                    href={`/admin/reports/${report.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-sm text-accent-ink hover:bg-accent-soft"
                  >
                    <span className="wrap-break-word">{report.name}</span>
                    <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0" />
                  </Link>
                </li>
              ))}
            </ul>
          </article>
        )}
      </div>
      {q && filteredDashboards.length === 0 && filteredStandaloneReports.length === 0 && (
        <p className="rounded-2xl border border-dashed border-card-border p-8 text-center text-sm text-text-muted">
          No dashboards or reports match &ldquo;{search}&rdquo;.
        </p>
      )}
      {dashboards.length === 0 && reports.length === 0 && !dashboardsQuery.isError && !reportsQuery.isError && (
        <p className="rounded-2xl border border-dashed border-card-border p-8 text-center text-text-muted">
          You have no assigned dashboards or reports. Contact your administrator to request access.
        </p>
      )}
    </div>
  );
}
