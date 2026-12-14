'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Check, AlertCircle, Shield, Users, FileSpreadsheet, Trash2, Search } from 'lucide-react';
import api from '@/lib/api';
import { getApiErrorMessage } from '@/lib/types';

interface AdminUserRow {
  id: string;
  email: string;
  createdAt: string;
}

interface DashboardAssignmentRow {
  id: string;
  userId: string;
  dashboardId: string;
  permissionsJson: string;
}

interface DashboardPermissions {
  read: boolean;
  detail: boolean;
  export: boolean;
}

interface ReportSummaryRow {
  id: string;
  name: string;
  dashboardId?: string | null;
}

interface ReportAssignmentRow {
  id: string;
  userId: string;
  reportId: string;
  canExport: boolean;
}

function parsePerms(raw: string | undefined): DashboardPermissions {
  if (!raw) return { read: false, detail: false, export: false };
  try {
    const parsed = JSON.parse(raw) as Partial<DashboardPermissions>;
    const read = !!parsed.read;
    return {
      read,
      detail: read && !!parsed.detail,
      export: read && !!parsed.export
    };
  } catch {
    return { read: false, detail: false, export: false };
  }
}

export default function AccessTab({ dashboardId }: { dashboardId: string }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerErr, setBannerErr] = useState('');

  const { data: admins = [], isLoading: loadingAdmins } = useQuery<AdminUserRow[]>({
    queryKey: ['admins'],
    queryFn: () => api.get<AdminUserRow[]>('/admins').then(r => r.data)
  });

  const { data: assignments = [], isLoading: loadingAssignments } = useQuery<DashboardAssignmentRow[]>({
    queryKey: ['assignments'],
    queryFn: () => api.get<DashboardAssignmentRow[]>('/assignments').then(r => r.data)
  });

  const { data: reports = [], isLoading: loadingReports } = useQuery<ReportSummaryRow[]>({
    queryKey: ['reports', dashboardId],
    queryFn: () => api.get<ReportSummaryRow[]>('/reports', { params: { dashboardId } }).then(r => r.data)
  });

  const { data: reportAssignments = [] } = useQuery<ReportAssignmentRow[]>({
    queryKey: ['reportAssignments'],
    queryFn: () => api.get<ReportAssignmentRow[]>('/assignments/reports').then(r => r.data)
  });

  const dashAssignmentByUser = useMemo(() => {
    const map = new Map<string, DashboardAssignmentRow>();
    for (const row of assignments) {
      if (row.dashboardId === dashboardId) {
        map.set(row.userId, row);
      }
    }
    return map;
  }, [assignments, dashboardId]);

  const reportAssignmentsByReport = useMemo(() => {
    const map = new Map<string, Map<string, ReportAssignmentRow>>();
    for (const row of reportAssignments) {
      let inner = map.get(row.reportId);
      if (!inner) {
        inner = new Map<string, ReportAssignmentRow>();
        map.set(row.reportId, inner);
      }
      inner.set(row.userId, row);
    }
    return map;
  }, [reportAssignments]);

  const saveDashAccessMutation = useMutation({
    mutationFn: ({ userId, permissions }: { userId: string; permissions: DashboardPermissions }) =>
      api.post('/assignments', { userId, dashboardId, permissions }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assignments'] });
      queryClient.invalidateQueries({ queryKey: ['admins'] });
      setBannerErr('');
      setBannerMsg('Updated dashboard access permissions.');
    },
    onError: (err: unknown) => {
      setBannerMsg('');
      setBannerErr(getApiErrorMessage(err, 'Failed to update dashboard access.'));
    }
  });

  const revokeDashAccessMutation = useMutation({
    mutationFn: (assignmentId: string) => api.delete(`/assignments/${assignmentId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assignments'] });
      queryClient.invalidateQueries({ queryKey: ['admins'] });
      setBannerErr('');
      setBannerMsg('Revoked dashboard access for admin user.');
    },
    onError: (err: unknown) => {
      setBannerMsg('');
      setBannerErr(getApiErrorMessage(err, 'Failed to revoke dashboard access.'));
    }
  });

  const saveReportAccessMutation = useMutation({
    mutationFn: ({ userId, reportId, canExport }: { userId: string; reportId: string; canExport: boolean }) =>
      api.post('/assignments/reports', { userId, reportId, canExport }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reportAssignments'] });
      setBannerErr('');
      setBannerMsg('Updated report access.');
    },
    onError: (err: unknown) => {
      setBannerMsg('');
      setBannerErr(getApiErrorMessage(err, 'Failed to update report access.'));
    }
  });

  const revokeReportAccessMutation = useMutation({
    mutationFn: (assignmentId: string) => api.delete(`/assignments/reports/${assignmentId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reportAssignments'] });
      setBannerErr('');
      setBannerMsg('Removed report assignment.');
    },
    onError: (err: unknown) => {
      setBannerMsg('');
      setBannerErr(getApiErrorMessage(err, 'Failed to remove report assignment.'));
    }
  });

  const filteredAdmins = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return admins;
    return admins.filter(a => a.email.toLowerCase().includes(q));
  }, [admins, search]);

  const busy =
    saveDashAccessMutation.isPending ||
    revokeDashAccessMutation.isPending ||
    saveReportAccessMutation.isPending ||
    revokeReportAccessMutation.isPending;

  if (loadingAdmins || loadingAssignments) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-card-border bg-card-bg p-6 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-text-main flex items-center gap-2">
              <Shield className="h-5 w-5 text-accent shrink-0" />
              Dashboard Access &amp; Viewer Permissions
            </h2>
            <p className="text-xs text-text-muted mt-1">
              Control which Admin viewers can open this dashboard, browse underlying tables/detail drill-through, and export CSVs. Super Admins always retain full access.
            </p>
          </div>
          <Link
            href="/super-admin/admins"
            className="inline-flex items-center gap-1.5 rounded-xl border border-card-border bg-card-bg hover:bg-surface-subtle px-3.5 py-2 text-xs font-bold text-text-main shrink-0"
          >
            <Users className="h-3.5 w-3.5 text-text-muted" />
            Manage Admin Accounts
          </Link>
        </div>

        {bannerMsg && (
          <div className="rounded-xl border border-success-line bg-success-soft px-4 py-3 text-xs font-semibold text-success-ink flex items-center gap-2">
            <Check className="h-4 w-4 text-success shrink-0" />
            <span>{bannerMsg}</span>
          </div>
        )}
        {bannerErr && (
          <div className="rounded-xl border border-danger-line bg-danger-soft px-4 py-3 text-xs font-semibold text-danger-ink flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-danger shrink-0" />
            <span>{bannerErr}</span>
          </div>
        )}

        {admins.length > 0 && (
          <div className="relative max-w-sm">
            <Search className="h-4 w-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter admin users by email..."
              className="w-full rounded-xl border border-card-border bg-card-bg pl-9 pr-3 py-2 text-xs text-text-main"
            />
          </div>
        )}

        {filteredAdmins.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-card-border bg-surface-subtle p-8 text-center text-xs text-text-muted">
            {admins.length === 0
              ? 'No Admin viewer accounts exist yet. Create an Admin account first from Manage Admin Accounts.'
              : 'No Admin accounts match your search filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-card-border text-xs">
              <thead>
                <tr className="text-[10px] font-bold uppercase tracking-widest text-text-muted text-left">
                  <th className="py-3 pr-4">Admin User</th>
                  <th className="py-3 px-3 text-center">View Charts</th>
                  <th className="py-3 px-3 text-center">Browse Tables &amp; Detail</th>
                  <th className="py-3 px-3 text-center">Export CSV</th>
                  <th className="py-3 pl-3 text-right">Access State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border">
                {filteredAdmins.map((admin) => {
                  const asm = dashAssignmentByUser.get(admin.id);
                  const perms = parsePerms(asm?.permissionsJson);
                  const assigned = !!asm && perms.read;

                  return (
                    <tr key={admin.id} className="hover:bg-surface-subtle/60">
                      <td className="py-3.5 pr-4 font-bold text-text-main">{admin.email}</td>
                      <td className="py-3.5 px-3 text-center">
                        <input
                          type="checkbox"
                          aria-label={`View Charts for ${admin.email}`}
                          checked={assigned}
                          disabled={busy}
                          onChange={(e) => {
                            if (e.target.checked) {
                              saveDashAccessMutation.mutate({
                                userId: admin.id,
                                permissions: { read: true, detail: perms.detail, export: perms.export }
                              });
                            } else if (asm) {
                              revokeDashAccessMutation.mutate(asm.id);
                            }
                          }}
                          className="h-4 w-4 rounded border-card-border text-accent cursor-pointer"
                        />
                      </td>
                      <td className="py-3.5 px-3 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Browse Tables and Detail for ${admin.email}`}
                          checked={assigned && perms.detail}
                          disabled={busy || !assigned}
                          onChange={(e) =>
                            saveDashAccessMutation.mutate({
                              userId: admin.id,
                              permissions: { read: true, detail: e.target.checked, export: perms.export }
                            })
                          }
                          className="h-4 w-4 rounded border-card-border text-accent cursor-pointer disabled:opacity-40"
                        />
                      </td>
                      <td className="py-3.5 px-3 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Export CSV for ${admin.email}`}
                          checked={assigned && perms.export}
                          disabled={busy || !assigned}
                          onChange={(e) =>
                            saveDashAccessMutation.mutate({
                              userId: admin.id,
                              permissions: { read: true, detail: perms.detail, export: e.target.checked }
                            })
                          }
                          className="h-4 w-4 rounded border-card-border text-accent cursor-pointer disabled:opacity-40"
                        />
                      </td>
                      <td className="py-3.5 pl-3 text-right">
                        {assigned && asm ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => revokeDashAccessMutation.mutate(asm.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-danger-line bg-card-bg px-2.5 py-1 text-[11px] font-bold text-danger-ink hover:bg-danger-soft cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            Revoke
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              saveDashAccessMutation.mutate({
                                userId: admin.id,
                                permissions: { read: true, detail: false, export: false }
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-accent-soft border border-accent-line px-2.5 py-1 text-[11px] font-bold text-accent-ink hover:bg-accent-subtle cursor-pointer disabled:opacity-50"
                          >
                            Grant View
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-card-border bg-card-bg p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-text-main flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-accent shrink-0" />
              Linked Reports Access ({reports.length})
            </h2>
            <p className="text-xs text-text-muted mt-1">
              Assign individual tabular reports from this dashboard to Admin viewers and allow CSV exports where needed.
            </p>
          </div>
          <Link
            href={`/super-admin/dashboards/${dashboardId}/reports`}
            className="text-xs font-bold text-accent hover:underline shrink-0"
          >
            Open Report Builder →
          </Link>
        </div>

        {loadingReports ? (
          <p className="text-xs text-text-muted">Loading reports...</p>
        ) : reports.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-card-border bg-surface-subtle p-6 text-center text-xs text-text-muted">
            No tabular reports are linked to this dashboard yet.
          </div>
        ) : admins.length === 0 ? (
          <p className="text-xs text-text-muted">Create an Admin account to assign reports.</p>
        ) : (
          <div className="space-y-3">
            {reports.map((report) => {
              const userMap = reportAssignmentsByReport.get(report.id);
              return (
                <div key={report.id} className="rounded-xl border border-card-border bg-surface-subtle/50 p-4 space-y-3">
                  <div className="font-bold text-sm text-text-main">{report.name}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {filteredAdmins.map((admin) => {
                      const asm = userMap?.get(admin.id);
                      const isAssigned = !!asm;
                      const canExport = !!asm?.canExport;
                      return (
                        <div
                          key={admin.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-card-border bg-card-bg px-3 py-2 text-xs"
                        >
                          <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isAssigned}
                              disabled={busy}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  saveReportAccessMutation.mutate({
                                    userId: admin.id,
                                    reportId: report.id,
                                    canExport: false
                                  });
                                } else if (asm) {
                                  revokeReportAccessMutation.mutate(asm.id);
                                }
                              }}
                              className="h-3.5 w-3.5 rounded border-card-border text-accent"
                            />
                            <span className="truncate font-semibold text-text-main">{admin.email}</span>
                          </label>
                          {isAssigned && (
                            <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-text-muted shrink-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={canExport}
                                disabled={busy}
                                onChange={(e) =>
                                  saveReportAccessMutation.mutate({
                                    userId: admin.id,
                                    reportId: report.id,
                                    canExport: e.target.checked
                                  })
                                }
                                className="h-3.5 w-3.5 rounded border-card-border text-accent"
                              />
                              Export
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
