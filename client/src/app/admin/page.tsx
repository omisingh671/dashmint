'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '@/lib/api';
import Link from 'next/link';
import { Database, ArrowRight, Shield } from 'lucide-react';
import { DashboardSummary } from '@/lib/types';
import type { AssignedReport } from '@/components/ReportViewer';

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

  if (dashboardsQuery.isPending || reportsQuery.isPending) {
    return (
      <div role="status" aria-label="Loading dashboards and reports" className="flex flex-1 items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="flex-1 p-4 sm:p-8 lg:p-12 space-y-6 sm:space-y-8">
      <div>
        <h1 className="text-2xl sm:text-3xl font-black text-text-main tracking-tight">Your dashboards and reports</h1>
      </div>

      {(dashboardsQuery.isError || reportsQuery.isError) && (
        <p role="alert" className="text-sm text-red-700">Some assignments could not be loaded. Refresh the page to try again.</p>
      )}
      {reports.length > 0 && (
        <section aria-labelledby="assigned-reports-heading" className="space-y-3">
          <h2 id="assigned-reports-heading" className="text-lg font-bold">Assigned reports</h2>
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {reports.map(report => (
              <li key={report.id}>
                <Link
                  href={`/admin/reports/${report.id}`}
                  className="flex h-full items-center justify-between gap-3 rounded-xl border border-card-border bg-white px-4 py-3 font-semibold hover:border-indigo-400"
                >
                  <span>
                    {report.name}
                    {report.description && <span className="block text-sm font-normal text-text-muted">{report.description}</span>}
                  </span>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-indigo-600" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dashboards.length > 0 && (
        <section aria-labelledby="assigned-dashboards-heading" className="space-y-3">
          <h2 id="assigned-dashboards-heading" className="text-lg font-bold">Dashboards</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {dashboards.map((db) => (
              <div
                key={db.id}
                className="bg-white border border-card-border hover:border-slate-300 rounded-2xl p-6 flex flex-col justify-between transition-all duration-300 shadow-md glow-card"
              >
                <div>
                  <div className="flex items-center gap-3.5 mb-5">
                    <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl border border-indigo-100">
                      <Database className="h-5.5 w-5.5" />
                    </div>
                    <h3 className="text-lg font-black text-text-main tracking-tight leading-tight">{db.name}</h3>
                  </div>

                  <p className="text-text-muted text-sm font-medium line-clamp-3 mb-6 leading-relaxed">
                    {db.description || <span className="text-slate-450 italic">No description provided</span>}
                  </p>
                </div>

                <div className="border-t border-card-border pt-4 sm:pt-5 flex flex-wrap items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-xs text-indigo-750 font-bold bg-indigo-50 px-3 py-1.5 border border-indigo-150 rounded-xl whitespace-nowrap">
                    <Shield className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                    Access Granted
                  </span>

                  <Link
                    href={`/admin/dashboard/${db.id}`}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white px-4 sm:px-5 py-2.5 sm:py-3 text-xs font-bold transition-all shadow-md shadow-indigo-600/10 border border-indigo-400/10 whitespace-nowrap"
                  >
                    Enter Portal
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {dashboards.length === 0 && reports.length === 0 && !dashboardsQuery.isError && !reportsQuery.isError && (
        <div className="border border-dashed border-card-border p-12 text-center text-text-muted rounded-3xl font-medium">
          You have no assigned dashboards or reports. Contact your system administrator to request access.
        </div>
      )}
    </div>
  );
}
