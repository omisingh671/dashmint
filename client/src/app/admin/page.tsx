'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { ArrowRight, Database, FileText } from 'lucide-react';
import api from '@/lib/api';
import { DashboardSummary } from '@/lib/types';
import type { AssignedReport } from '@/components/ReportViewer';

function ReportLinks({ reports, dashboardId }: { reports: AssignedReport[]; dashboardId?: string }) {
  if (!reports.length) return null;
  return (
    <details className="border-t border-card-border pt-3" open={!dashboardId || undefined}>
      <summary className="cursor-pointer rounded-sm text-sm font-semibold text-text-main">
        {reports.length} {reports.length === 1 ? 'report' : 'reports'}
      </summary>
      <ul className="mt-2 space-y-1">
        {reports.map(report => (
          <li key={report.id}>
            <Link
              href={dashboardId ? `/admin/dashboard/${dashboardId}/report/${report.id}` : `/admin/reports/${report.id}`}
              className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-sm text-indigo-700 hover:bg-indigo-50"
            >
              <span className="wrap-break-word">{report.name}</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function AdminOverview() {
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
  const reportsByDashboard = new Map<string, AssignedReport[]>();
  const standaloneReports: AssignedReport[] = [];
  for (const report of reports) {
    if (!dashboardIds.has(report.dashboardId)) {
      standaloneReports.push(report);
      continue;
    }
    const assigned = reportsByDashboard.get(report.dashboardId) || [];
    assigned.push(report);
    reportsByDashboard.set(report.dashboardId, assigned);
  }

  if (dashboardsQuery.isPending || reportsQuery.isPending) {
    return (
      <div role="status" aria-label="Loading dashboards and reports" className="flex flex-1 items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
      </div>
    );
  }

  const cardClass = 'space-y-4 rounded-2xl border border-card-border bg-white p-5 shadow-sm sm:p-6';

  return (
    <div className="flex-1 space-y-6 p-4 sm:p-8 lg:p-12">
      <h1 className="text-2xl font-black tracking-tight text-text-main sm:text-3xl">Your dashboards and reports</h1>
      {(dashboardsQuery.isError || reportsQuery.isError) && (
        <p role="alert" className="text-sm text-red-700">Some assignments could not be loaded. Refresh the page to try again.</p>
      )}
      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {dashboards.map(dashboard => (
          <article key={dashboard.id} className={cardClass}>
            <div className="flex items-start gap-3">
              <Database aria-hidden="true" className="h-10 w-10 shrink-0 rounded-xl bg-indigo-50 p-2.5 text-indigo-600" />
              <div className="min-w-0">
                <h2 className="wrap-break-word font-bold leading-tight text-text-main">{dashboard.name}</h2>
                {dashboard.description && <p className="mt-1 text-sm text-text-muted">{dashboard.description}</p>}
              </div>
            </div>
            <Link
              href={`/admin/dashboard/${dashboard.id}`}
              aria-label={`Open dashboard: ${dashboard.name}`}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-bold text-white hover:bg-indigo-500"
            >
              Open dashboard <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
            <ReportLinks dashboardId={dashboard.id} reports={reportsByDashboard.get(dashboard.id) || []} />
          </article>
        ))}
        {standaloneReports.length > 0 && (
          <article className={cardClass}>
            <div className="flex items-center gap-3">
              <FileText aria-hidden="true" className="h-10 w-10 shrink-0 rounded-xl bg-indigo-50 p-2.5 text-indigo-600" />
              <h2 className="font-bold text-text-main">Reports shared with you</h2>
            </div>
            <ReportLinks reports={standaloneReports} />
          </article>
        )}
      </div>
      {dashboards.length === 0 && reports.length === 0 && !dashboardsQuery.isError && !reportsQuery.isError && (
        <p className="rounded-2xl border border-dashed border-card-border p-8 text-center text-text-muted">
          You have no assigned dashboards or reports. Contact your administrator to request access.
        </p>
      )}
    </div>
  );
}
