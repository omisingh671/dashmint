'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Check, AlertCircle, Shield, Users, FileSpreadsheet, Trash2, Search, Filter, Plus } from 'lucide-react';
import api from '@/lib/api';
import { getApiErrorMessage, type SchemaModelMeta } from '@/lib/types';

interface RowFilterPolicyItem {
  table: string;
  field: string;
  operator: 'equals' | 'notEquals' | 'in';
  value: string | string[];
}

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
  rowFilters?: RowFilterPolicyItem[];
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
      export: read && !!parsed.export,
      rowFilters: Array.isArray(parsed.rowFilters) ? parsed.rowFilters : []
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
  const [rlsAdminId, setRlsAdminId] = useState<string | null>(null);
  const [rlsTable, setRlsTable] = useState('');
  const [rlsField, setRlsField] = useState('');
  const [rlsOperator, setRlsOperator] = useState<'equals' | 'notEquals' | 'in'>('equals');
  const [rlsValue, setRlsValue] = useState('');

  const { data: dashMeta } = useQuery<{ models?: SchemaModelMeta[] }>({
    queryKey: ['dashboard', dashboardId],
    queryFn: () => api.get<{ models?: SchemaModelMeta[] }>(`/dashboards/${dashboardId}`).then(r => r.data)
  });
  const visibleModels = useMemo(() => (dashMeta?.models ?? []).filter(m => m.isVisible), [dashMeta?.models]);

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
                  <th className="py-3 pr-4">Team Member</th>
                  <th className="py-3 px-3 text-center">View Dashboard</th>
                  <th className="py-3 px-3 text-center">Inspect Raw Rows</th>
                  <th className="py-3 px-3 text-center">Download CSV</th>
                  <th className="py-3 pl-3 text-right">Access Controls</th>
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
                                permissions: { read: true, detail: perms.detail, export: perms.export, rowFilters: perms.rowFilters }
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
                              permissions: { read: true, detail: e.target.checked, export: perms.export, rowFilters: perms.rowFilters }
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
                              permissions: { read: true, detail: perms.detail, export: e.target.checked, rowFilters: perms.rowFilters }
                            })
                          }
                          className="h-4 w-4 rounded border-card-border text-accent cursor-pointer disabled:opacity-40"
                        />
                      </td>
                      <td className="py-3.5 pl-3 text-right space-x-2">
                        {assigned && asm ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                const nextOpen = rlsAdminId === admin.id ? null : admin.id;
                                setRlsAdminId(nextOpen);
                                if (nextOpen && !rlsTable && visibleModels[0]) {
                                  setRlsTable(visibleModels[0].name);
                                  setRlsField(visibleModels[0].fields.find(f => f.isVisible)?.name || '');
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-card-border bg-card-bg px-2.5 py-1 text-[11px] font-bold text-text-main hover:bg-surface-subtle cursor-pointer"
                            >
                              <Filter className="h-3 w-3 text-accent" />
                              Data Filters ({perms.rowFilters?.length ?? 0})
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => revokeDashAccessMutation.mutate(asm.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-danger-line bg-card-bg px-2.5 py-1 text-[11px] font-bold text-danger-ink hover:bg-danger-soft cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              Revoke
                            </button>
                          </>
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
        {rlsAdminId && (() => {
          const admin = admins.find(a => a.id === rlsAdminId);
          const asm = dashAssignmentByUser.get(rlsAdminId);
          if (!admin || !asm) return null;
          const perms = parsePerms(asm.permissionsJson);
          const currentFilters = perms.rowFilters ?? [];
          const activeTable = rlsTable || visibleModels[0]?.name || '';
          const tableFields = (visibleModels.find(m => m.name === activeTable)?.fields ?? []).filter(f => f.isVisible);
          const activeField = tableFields.some(f => f.name === rlsField) ? rlsField : (tableFields[0]?.name || '');

          return (
            <div className="rounded-xl border border-accent-line bg-surface-subtle p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-text-main">
                    Data Visibility Rules for {admin.email}
                  </h3>
                  <p className="text-[11px] text-text-muted">
                    Only show matching rows in every chart, table, and CSV download for this team member.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRlsAdminId(null)}
                  className="text-xs font-semibold text-text-muted hover:text-text-main cursor-pointer"
                >
                  Close
                </button>
              </div>

              {currentFilters.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {currentFilters.map((rf, idx) => (
                    <span
                      key={`${rf.table}.${rf.field}.${idx}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-card-border bg-card-bg px-2.5 py-1 font-mono text-[11px] text-text-main"
                    >
                      {rf.table}.{rf.field} {rf.operator === 'equals' ? 'is' : rf.operator === 'notEquals' ? 'is not' : 'is one of'} {Array.isArray(rf.value) ? rf.value.join(', ') : rf.value}
                      <button
                        type="button"
                        aria-label="Remove row filter"
                        onClick={() => {
                          const next = currentFilters.filter((_, i) => i !== idx);
                          saveDashAccessMutation.mutate({
                            userId: admin.id,
                            permissions: { ...perms, read: true, rowFilters: next }
                          });
                        }}
                        className="text-text-muted hover:text-danger-ink cursor-pointer"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {visibleModels.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  <select
                    aria-label="RLS table"
                    value={activeTable}
                    onChange={(e) => {
                      const t = e.target.value;
                      setRlsTable(t);
                      setRlsField((visibleModels.find(m => m.name === t)?.fields ?? []).find(f => f.isVisible)?.name || '');
                    }}
                    className="rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs"
                  >
                    {visibleModels.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
                  </select>
                  <select
                    aria-label="RLS field"
                    value={activeField}
                    onChange={(e) => setRlsField(e.target.value)}
                    className="rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs"
                  >
                    {tableFields.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                  </select>
                  <select
                    aria-label="RLS operator"
                    value={rlsOperator}
                    onChange={(e) => setRlsOperator(e.target.value as 'equals' | 'notEquals' | 'in')}
                    className="rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs"
                  >
                    <option value="equals">is</option>
                    <option value="notEquals">is not</option>
                    <option value="in">is one of (comma-separated)</option>
                  </select>
                  <input
                    type="text"
                    aria-label="RLS value"
                    value={rlsValue}
                    onChange={(e) => setRlsValue(e.target.value)}
                    placeholder={rlsOperator === 'in' ? 'val1, val2' : 'Exact value'}
                    className="rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busy || !activeTable || !activeField || !rlsValue.trim()}
                    onClick={() => {
                      const parsedVal = rlsOperator === 'in'
                        ? rlsValue.split(',').map(v => v.trim()).filter(Boolean)
                        : rlsValue.trim();
                      if (Array.isArray(parsedVal) && parsedVal.length === 0) return;
                      saveDashAccessMutation.mutate({
                        userId: admin.id,
                        permissions: {
                          ...perms,
                          read: true,
                          rowFilters: [
                            ...currentFilters,
                            { table: activeTable, field: activeField, operator: rlsOperator, value: parsedVal }
                          ]
                        }
                      });
                      setRlsValue('');
                    }}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-on-accent hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Rule
                  </button>
                </div>
              )}
            </div>
          );
        })()}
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
