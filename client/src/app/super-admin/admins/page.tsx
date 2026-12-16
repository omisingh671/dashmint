'use client';

import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import { Plus, Edit2, Trash2, Shield, X, Database, Search } from 'lucide-react';
import ConfirmationModal from '@/components/ConfirmationModal';
import { getApiErrorMessage } from '@/lib/types';

interface AdminDashboardAssignment {
  dashboardId: string;
  dashboard: { name: string };
}

interface AdminUserItem {
  id: string;
  email: string;
  createdAt: string;
  assignments?: AdminDashboardAssignment[];
}

interface AssignmentRecordItem {
  id: string;
  userId: string;
  dashboardId: string;
  permissionsJson: string;
  dashboard: { id?: string; name: string };
}

interface DashboardListItem {
  id: string;
  name: string;
}

interface ParsedPermissions {
  read?: boolean;
  export?: boolean;
  detail?: boolean;
}

export default function AdminsManagement() {
  const queryClient = useQueryClient();
  const [activeModal, setActiveModal] = useState<'create' | 'edit' | 'assign' | null>(null);
  const [selectedAdmin, setSelectedAdmin] = useState<AdminUserItem | null>(null);

  // Form states
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  // Assignment states
  const [dashboardId, setDashboardId] = useState('');
  const [canRead, setCanRead] = useState(true);
  const [canReadDetail, setCanReadDetail] = useState(false);
  const [canExport, setCanExport] = useState(false);

  // Confirmation modal states
  const [confirmConfig, setConfirmConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    onConfirm: () => void;
    variant?: 'danger' | 'info';
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
    variant: 'danger'
  });

  // Queries
  const { data: admins, isLoading: al } = useQuery<AdminUserItem[]>({
    queryKey: ['admins'],
    queryFn: () => api.get<AdminUserItem[]>('/admins').then(res => res.data)
  });

  const { data: dashboards } = useQuery<DashboardListItem[]>({
    queryKey: ['dashboards'],
    queryFn: () => api.get<DashboardListItem[]>('/dashboards').then(res => res.data)
  });

  const { data: assignments } = useQuery<AssignmentRecordItem[]>({
    queryKey: ['assignments'],
    queryFn: () => api.get<AssignmentRecordItem[]>('/assignments').then(res => res.data),
    enabled: activeModal === 'assign'
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: (newAdmin: { email: string; password: string }) => api.post('/admins', newAdmin),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admins'] });
      closeModal();
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to create admin account'));
    }
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: { email: string; password?: string } }) => api.put(`/admins/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admins'] });
      closeModal();
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to update admin account'));
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/admins/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admins'] });
    }
  });

  const assignMutation = useMutation({
    mutationFn: (newAssignment: { userId: string; dashboardId: string; permissions: ParsedPermissions }) =>
      api.post('/assignments', newAssignment),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assignments'] });
      queryClient.invalidateQueries({ queryKey: ['admins'] });
      setDashboardId('');
      setCanRead(true);
      setCanReadDetail(false);
      setCanExport(false);
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to assign dashboard'));
    }
  });

  const unassignMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/assignments/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assignments'] });
      queryClient.invalidateQueries({ queryKey: ['admins'] });
    }
  });

  const openCreateModal = () => {
    setError('');
    setEmail('');
    setPassword('');
    setActiveModal('create');
  };

  const openEditModal = (admin: AdminUserItem) => {
    setError('');
    setSelectedAdmin(admin);
    setEmail(admin.email);
    setPassword('');
    setActiveModal('edit');
  };

  const openAssignModal = (admin: AdminUserItem) => {
    setError('');
    setSelectedAdmin(admin);
    setDashboardId('');
    setCanRead(true);
    setCanReadDetail(false);
    setCanExport(false);
    setActiveModal('assign');
  };

  const closeModal = () => {
    setActiveModal(null);
    setSelectedAdmin(null);
    setEmail('');
    setPassword('');
    setError('');
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createMutation.mutate({ email, password });
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAdmin) return;
    updateMutation.mutate({ id: selectedAdmin.id, data: { email, password: password || undefined } });
  };

  const handleAssignSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dashboardId || !selectedAdmin) return;
    assignMutation.mutate({
      userId: selectedAdmin.id,
      dashboardId,
      permissions: { read: canRead, export: canRead && canExport, detail: canRead && canReadDetail }
    });
  };

  if (al) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent"></div>
      </div>
    );
  }

  // Filter assignments for selected admin
  const adminAssignments = assignments?.filter(asm => asm.userId === selectedAdmin?.id) || [];

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-text-main tracking-tight">Admin Users Management</h1>
          <p className="text-text-muted mt-1.5 text-sm font-medium">Create admin accounts and assign granular dashboards access.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative sm:w-64">
            <Search className="h-4 w-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter admin emails..."
              className="w-full rounded-xl border border-card-border bg-card-bg pl-9 pr-3 py-2.5 text-xs text-text-main shadow-xs"
            />
          </div>
          <button
            onClick={openCreateModal}
            className="flex items-center justify-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-3 text-sm font-bold text-on-accent shadow-lg shadow-accent/20 border border-accent-line/20 transition-all cursor-pointer"
          >
            <Plus className="h-4.5 w-4.5" />
            Add Admin Account
          </button>
        </div>
      </div>

      {/* Admins Table */}
      <div className="bg-card-bg border border-card-border rounded-2xl shadow-md overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-card-border">
            <thead className="bg-surface-subtle border-b border-card-border">
              <tr>
                <th className="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider text-text-muted">Email Address</th>
                <th className="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider text-text-muted">Assigned Dashboards</th>
                <th className="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider text-text-muted">Created At</th>
                <th className="px-6 py-4 text-right text-xs font-bold uppercase tracking-wider text-text-muted">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border bg-card-bg">
              {(() => {
                const q = search.trim().toLowerCase();
                const filtered = (admins || []).filter((a: { email?: string }) =>
                  !q || String(a.email || '').toLowerCase().includes(q)
                );
                if (filtered.length === 0) {
                  return (
                    <tr>
                      <td colSpan={4} className="py-12 text-center text-text-muted font-medium">
                        {admins && admins.length > 0 ? 'No admin accounts match your search.' : 'No admin accounts found. Click Add Admin Account to create one.'}
                      </td>
                    </tr>
                  );
                }
                return filtered.map((admin) => (
                  <tr key={admin.id} className="hover:bg-surface-subtle transition-all duration-150">
                    <td className="whitespace-nowrap px-6 py-4.5 text-sm font-bold text-text-main">
                      {admin.email}
                    </td>
                    <td className="px-6 py-4.5 text-sm text-text-muted font-medium">
                      {admin.assignments && admin.assignments.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {admin.assignments.map((asm, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center rounded-lg bg-accent-soft border border-accent-line px-2.5 py-1 text-xs font-bold text-accent-ink"
                            >
                              {asm.dashboard.name}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-text-muted italic">None assigned</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4.5 text-xs text-text-muted font-mono font-medium">
                      {new Date(admin.createdAt).toLocaleDateString()}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4.5 text-sm font-medium text-right space-x-2">
                      <button
                        onClick={() => openAssignModal(admin)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent-soft hover:bg-accent-subtle text-accent-ink px-3.5 py-2 text-xs font-bold border border-accent-line hover:border-accent-line transition-all cursor-pointer"
                      >
                        <Shield className="h-3.5 w-3.5" />
                        Manage Access
                      </button>
                      <button
                        onClick={() => openEditModal(admin)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-card-bg hover:bg-surface-subtle text-text-main px-3.5 py-2 text-xs font-bold border border-card-border hover:border-line-strong transition-all cursor-pointer"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <button
                        onClick={() => {
                          setConfirmConfig({
                            isOpen: true,
                            title: 'Delete Admin Account',
                            message: `Are you sure you want to delete ${admin.email}? This action cannot be undone.`,
                            confirmLabel: 'Delete Account',
                            variant: 'danger',
                            onConfirm: () => {
                              deleteMutation.mutate(admin.id);
                              setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                            }
                          });
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-danger-soft hover:bg-danger-subtle text-danger px-3.5 py-2 text-xs font-bold border border-danger-line transition-all cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </td>
                  </tr>
                ));
              })()}
            </tbody>
          </table>
        </div>
      </div>

      {/* CREATE / EDIT MODAL */}
      {activeModal && (activeModal === 'create' || activeModal === 'edit') && (
        <div className="fixed inset-0 bg-scrim/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-card-bg border border-card-border rounded-3xl max-w-md w-full p-7 shadow-2xl relative">
            <button
              onClick={closeModal}
              className="absolute top-5 right-5 text-text-muted hover:text-text-main p-1 hover:bg-surface-hover rounded-lg transition-all"
            >
              <X className="h-5 w-5" />
            </button>
            <h2 className="text-xl font-bold text-text-main mb-5 tracking-tight">
              {activeModal === 'create' ? 'Create Admin Account' : 'Edit Admin Account'}
            </h2>

            {error && (
              <div className="mb-5 bg-danger-soft border border-danger-line text-danger-ink text-xs p-3.5 rounded-xl leading-relaxed">
                {error}
              </div>
            )}

            <form onSubmit={activeModal === 'create' ? handleCreateSubmit : handleEditSubmit} className="space-y-5">
              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-3 px-4 text-text-main placeholder-slate-400 sm:text-sm"
                  placeholder="admin@company.com"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">
                  Password {activeModal === 'edit' && <span className="text-text-muted font-normal lowercase">(leave blank to skip)</span>}
                </label>
                <input
                  type="password"
                  required={activeModal === 'create'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-3 px-4 text-text-main placeholder-slate-400 sm:text-sm"
                  placeholder="••••••••"
                />
              </div>

              <div className="pt-2 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-xl bg-card-bg border border-card-border px-5 py-2.5 text-sm font-semibold text-text-muted hover:bg-surface-subtle hover:text-text-main cursor-pointer transition-all"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending || updateMutation.isPending}
                  className="rounded-xl bg-accent px-5 py-2.5 text-sm font-bold text-on-accent hover:bg-accent-hover cursor-pointer disabled:opacity-50 transition-all active:scale-95"
                >
                  {activeModal === 'create' ? 'Create Account' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DASHBOARD ACCESS ASSIGNMENT MODAL */}
      {activeModal === 'assign' && selectedAdmin && (
        <div className="fixed inset-0 bg-scrim/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-card-bg border border-card-border rounded-3xl max-w-lg w-full p-7 shadow-2xl relative">
            <button
              onClick={closeModal}
              className="absolute top-5 right-5 text-text-muted hover:text-text-main p-1 hover:bg-surface-hover rounded-lg transition-all"
            >
              <X className="h-5 w-5" />
            </button>
            <h2 className="text-xl font-bold text-text-main">Manage Dashboard Access</h2>
            <p className="text-sm text-text-muted mt-1 mb-6">Configuring access controls for admin: <span className="font-semibold text-accent">{selectedAdmin.email}</span></p>

            {/* List active assignments */}
            <div className="mb-6">
              <h3 className="text-xs font-bold text-text-muted uppercase tracking-wider mb-2.5">Assigned Dashboards</h3>
              <div className="border border-card-border bg-surface-subtle rounded-2xl overflow-hidden divide-y divide-card-border">
                {adminAssignments.length > 0 ? (
                  adminAssignments.map((asm) => {
                    let perms: ParsedPermissions = {};
                    try {
                      perms = JSON.parse(asm.permissionsJson) as ParsedPermissions;
                    } catch {
                      perms = {};
                    }

                    return (
                      <div key={asm.id} className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <Database className="h-4 w-4 text-accent shrink-0 mt-0.5" />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <span className="block font-bold text-text-main leading-snug wrap-break-word">{asm.dashboard.name}</span>
                            <div className="text-[10px] text-text-muted font-mono flex flex-wrap gap-1.5">
                              {perms.read && <span className="bg-card-bg px-2 py-0.5 rounded-md text-success-ink border border-success-line font-bold">Read</span>}
                              {perms.export && <span className="bg-card-bg px-2 py-0.5 rounded-md text-accent border border-accent-line font-bold">Export</span>}
                            </div>
                          </div>
                        </div>
                        <button
                          onClick={() => {
                            setConfirmConfig({
                              isOpen: true,
                              title: 'Revoke Access',
                              message: `Remove access to ${asm.dashboard.name}?`,
                              confirmLabel: 'Revoke',
                              variant: 'danger',
                              onConfirm: () => {
                                unassignMutation.mutate(asm.id);
                                setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                              }
                            });
                          }}
                          className="shrink-0 whitespace-nowrap self-end sm:self-center text-xs font-bold text-danger hover:text-danger-ink px-2.5 py-1.5 hover:bg-danger-soft rounded-lg transition-colors cursor-pointer"
                        >
                          Revoke Access
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <div className="p-5 text-center text-text-muted text-sm font-medium">
                    No active dashboard assignments for this admin.
                  </div>
                )}
              </div>
            </div>

            {/* Create new assignment form */}
            <form onSubmit={handleAssignSubmit} className="space-y-4 border-t border-card-border pt-5">
              <h3 className="text-xs font-bold text-text-muted uppercase tracking-wider mb-1">Assign New Dashboard</h3>
              
              {error && (
                <div className="bg-danger-soft border border-danger-line text-danger-ink text-xs p-3 rounded-xl">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div>
                  <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">
                    Select Dashboard
                  </label>
                  <select
                    value={dashboardId}
                    onChange={(e) => setDashboardId(e.target.value)}
                    required
                    className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-3.5 text-text-main focus:border-accent sm:text-sm"
                  >
                    <option value="">-- Choose Dashboard --</option>
                    {dashboards?.map((db) => {
                      // Filter out dashboards that are already assigned
                      const isAssigned = adminAssignments.some(asm => asm.dashboardId === db.id);
                      if (isAssigned) return null;
                      return (
                        <option key={db.id} value={db.id}>{db.name}</option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2.5">
                    Permissions Allowed
                  </label>
                  <div className="space-y-2.5 flex flex-col pt-0.5">
                    <label className="inline-flex items-center text-sm font-semibold text-text-muted gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={canRead}
                        onChange={(e) => setCanRead(e.target.checked)}
                        className="h-4.5 w-4.5 rounded border-card-border bg-card-bg text-accent focus:ring-focus"
                      />
                      Can view dashboards
                    </label>
                    <label className="inline-flex items-center text-sm font-semibold text-text-muted gap-2.5">
                      <input type="checkbox" checked={canRead && canReadDetail} disabled={!canRead}
                        onChange={event => setCanReadDetail(event.target.checked)}
                        className="h-4.5 w-4.5 rounded border-card-border bg-card-bg text-accent focus:ring-focus" />
                      Can browse underlying table rows
                    </label>
                    <label className="inline-flex items-center text-sm font-semibold text-text-muted gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={canRead && canExport}
                        disabled={!canRead}
                        onChange={(e) => setCanExport(e.target.checked)}
                        className="h-4.5 w-4.5 rounded border-card-border bg-card-bg text-accent focus:ring-focus"
                      />
                      Can Export CSV (Export)
                    </label>
                  </div>
                </div>
              </div>

              <div className="pt-3 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-xl bg-card-bg border border-card-border px-5 py-2.5 text-sm font-semibold text-text-muted hover:bg-surface-subtle hover:text-text-main cursor-pointer transition-all"
                >
                  Done
                </button>
                <button
                  type="submit"
                  disabled={assignMutation.isPending || !dashboardId}
                  className="rounded-xl bg-accent px-5 py-2.5 text-sm font-bold text-on-accent hover:bg-accent-hover cursor-pointer disabled:opacity-50 transition-all active:scale-95"
                >
                  {assignMutation.isPending ? 'Assigning...' : 'Assign Dashboard'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONFIRMATION POPUP MODAL */}
      <ConfirmationModal
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        message={confirmConfig.message}
        confirmLabel={confirmConfig.confirmLabel}
        variant={confirmConfig.variant}
        onConfirm={confirmConfig.onConfirm}
        onCancel={() => setConfirmConfig(prev => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
