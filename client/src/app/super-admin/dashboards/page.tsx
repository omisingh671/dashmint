'use client';

import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import api from '@/lib/api';
import { Plus, Edit2, Trash2, Database, ArrowRight, ExternalLink, X, Copy, Search } from 'lucide-react';
import { DashboardSummary, DataSourceSummary, getApiErrorMessage } from '@/lib/types';
import ConfirmationModal from '@/components/ConfirmationModal';

export default function DashboardsManagement() {
  const queryClient = useQueryClient();
  const [activeModal, setActiveModal] = useState<'create' | 'edit' | null>(null);
  const [selectedDashboard, setSelectedDashboard] = useState<DashboardSummary | null>(null);

  // Form states
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [dataSourceId, setDataSourceId] = useState('');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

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
  const { data: dashboards, isLoading: dl } = useQuery<DashboardSummary[]>({
    queryKey: ['dashboards'],
    queryFn: () => api.get<DashboardSummary[]>('/dashboards').then(res => res.data)
  });

  const { data: dataSources } = useQuery<DataSourceSummary[]>({
    queryKey: ['data-sources'],
    queryFn: () => api.get<DataSourceSummary[]>('/data-sources').then(res => res.data)
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: (newDb: { name: string; description?: string; dataSourceId?: string }) => api.post('/dashboards', newDb),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      closeModal();
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to create dashboard'));
    }
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: { name: string; description?: string; dataSourceId?: string | null } }) =>
      api.put(`/dashboards/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      closeModal();
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to update dashboard'));
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/dashboards/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    }
  });

  const cloneMutation = useMutation({
    mutationFn: (id: string) => api.post(`/dashboards/${id}/clone`, { asDraft: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to duplicate dashboard'));
    }
  });

  const openCreateModal = () => {
    setError('');
    setName('');
    setDescription('');
    setDataSourceId(dataSources?.[0]?.id || '');
    setActiveModal('create');
  };

  const openEditModal = (db: DashboardSummary) => {
    setError('');
    setSelectedDashboard(db);
    setName(db.name);
    setDescription(db.description || '');
    setDataSourceId(db.dataSourceId || '');
    setActiveModal('edit');
  };

  const closeModal = () => {
    setActiveModal(null);
    setSelectedDashboard(null);
    setName('');
    setDescription('');
    setDataSourceId('');
    setError('');
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createMutation.mutate({ name, description, dataSourceId: dataSourceId || undefined });
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDashboard) return;
    updateMutation.mutate({
      id: selectedDashboard.id,
      data: { name, description, dataSourceId: dataSourceId || null }
    });
  };

  if (dl) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-text-main tracking-tight">Dashboards Configuration</h1>
          <p className="text-text-muted mt-1.5 text-sm font-medium">Configure dashboard properties and database introspection credentials.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative sm:w-64">
            <Search className="h-4 w-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter dashboards..."
              className="w-full rounded-xl border border-card-border bg-card-bg pl-9 pr-3 py-2.5 text-xs text-text-main shadow-xs"
            />
          </div>
          <button
            onClick={openCreateModal}
            className="flex items-center justify-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-3 text-sm font-bold text-on-accent shadow-lg shadow-accent/20 border border-accent-line/20 transition-all cursor-pointer"
          >
            <Plus className="h-4.5 w-4.5" />
            Create Dashboard
          </button>
        </div>
      </div>

      {/* Grid of dashboards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {(() => {
          const q = search.trim().toLowerCase();
          const filtered = (dashboards || []).filter(db =>
            !q || `${db.name} ${db.description || ''} ${db.connection?.database || ''}`.toLowerCase().includes(q)
          );
          if (filtered.length === 0) {
            return (
              <div className="col-span-full bg-card-bg border border-card-border p-16 text-center text-text-muted rounded-3xl font-medium">
                {dashboards && dashboards.length > 0
                  ? 'No dashboards match your filter.'
                  : 'No dashboards created yet. Click the create button above to start your first dashboard setup.'}
              </div>
            );
          }
          return filtered.map((db) => (
            <div
              key={db.id}
              className="bg-card-bg border border-card-border rounded-2xl p-6 flex flex-col justify-between hover:border-line-strong glow-card transition-all duration-300 shadow-md"
            >
              <div>
                <div className="flex items-center gap-3.5 mb-5">
                  <div className="p-3.5 bg-accent-soft text-accent rounded-2xl border border-accent-line">
                    <Database className="h-5.5 w-5.5" />
                  </div>
                  <h3 className="text-lg font-black text-text-main tracking-tight leading-tight">{db.name}</h3>
                </div>
                
                <p className="text-text-muted text-sm font-medium line-clamp-3 mb-4 leading-relaxed">
                  {db.description || <span className="text-text-muted italic">No description provided</span>}
                </p>

                <div className="flex flex-wrap items-center gap-1.5 mb-4 text-[10px] font-bold">
                  {(db.publishedPageCount ?? 0) > 0 ? (
                    <span className="rounded-full bg-success-soft border border-success-line px-2.5 py-0.5 text-success-ink">
                      Published · {db.publishedPageCount} page{db.publishedPageCount === 1 ? '' : 's'}
                    </span>
                  ) : (
                    <span className="rounded-full bg-surface-subtle border border-card-border px-2.5 py-0.5 text-text-muted">
                      No published pages
                    </span>
                  )}
                  {(db.draftPageCount ?? 0) > 0 && (
                    <span className="rounded-full bg-warning-soft border border-warning-line px-2.5 py-0.5 text-warning-ink">
                      {db.draftPageCount} draft
                    </span>
                  )}
                  <span
                    className={`rounded-full border px-2.5 py-0.5 ${
                      (db.assignmentCount ?? 0) > 0
                        ? 'bg-accent-soft border-accent-line text-accent-ink'
                        : 'bg-surface-subtle border-card-border text-text-muted'
                    }`}
                  >
                    {(db.assignmentCount ?? 0) > 0 ? `${db.assignmentCount} viewer${db.assignmentCount === 1 ? '' : 's'}` : '0 viewers'}
                  </span>
                  {(db.rulesetRuleCount ?? 0) > 0 && (
                    <span className="rounded-full bg-surface-subtle border border-card-border px-2.5 py-0.5 text-text-main">
                      {db.rulesetRuleCount} ruleset rule{db.rulesetRuleCount === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                {db.connection ? (
                  <div className="mb-6 bg-surface-subtle rounded-2xl p-4 text-xs font-mono text-text-muted border border-card-border">
                    <div className="flex justify-between py-1.5">
                      <span className="font-bold text-text-muted uppercase tracking-wider text-[10px]">Database:</span>
                      <span className="text-text-main font-bold">{db.connection.database}</span>
                    </div>
                    <div className="flex justify-between py-1.5 border-t border-card-border">
                      <span className="font-bold text-text-muted uppercase tracking-wider text-[10px]">Host:</span>
                      <span className="text-text-main font-semibold">{db.connection.host}:{db.connection.port}</span>
                    </div>
                  </div>
                ) : (
                  <div className="mb-6 bg-warning-soft text-warning-ink border border-warning-line rounded-2xl p-4 text-xs text-center font-semibold flex items-center justify-center gap-2">
                    <span className="text-warning text-sm">⚠️</span> Connection settings not configured
                  </div>
                )}
              </div>

              <div className="border-t border-card-border pt-5 flex flex-wrap items-center justify-between gap-2 mt-auto">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => openEditModal(db)}
                    className="p-2.5 bg-card-bg hover:bg-surface-subtle text-text-muted border border-card-border hover:border-line-strong rounded-xl hover:text-text-main transition-all cursor-pointer"
                    title="Edit name/description"
                    aria-label={`Edit ${db.name}`}
                  >
                    <Edit2 className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={cloneMutation.isPending}
                    onClick={() => cloneMutation.mutate(db.id)}
                    className="p-2.5 bg-card-bg hover:bg-surface-subtle text-text-muted border border-card-border hover:border-line-strong rounded-xl hover:text-accent transition-all cursor-pointer disabled:opacity-50"
                    title="Duplicate dashboard as draft"
                    aria-label={`Duplicate ${db.name}`}
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmConfig({
                        isOpen: true,
                        title: 'Delete Dashboard',
                        message: `Are you sure you want to delete the dashboard "${db.name}"? This action will permanently remove the dashboard and all its database connection configuration.`,
                        confirmLabel: 'Delete Dashboard',
                        variant: 'danger',
                        onConfirm: () => {
                          deleteMutation.mutate(db.id);
                          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                        }
                      });
                    }}
                    className="p-2.5 bg-danger-soft hover:bg-danger-subtle border border-danger-line text-danger hover:text-danger-ink rounded-xl transition-all cursor-pointer"
                    title="Delete dashboard"
                    aria-label={`Delete ${db.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <Link
                    href={`/admin/dashboard/${db.id}`}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-card-bg hover:bg-surface-subtle border border-card-border px-3.5 py-2.5 text-xs font-bold text-text-main hover:text-accent transition-all"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Dashboard
                  </Link>
                  <Link
                    href={`/super-admin/dashboards/${db.id}`}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 text-on-accent px-4 py-2.5 text-xs font-bold shadow-md shadow-accent/10 border border-accent-line/10 transition-all"
                  >
                    Configure
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            </div>
          ));
        })()}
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
              {activeModal === 'create' ? 'Create Dashboard' : 'Edit Dashboard Details'}
            </h2>

            {error && (
              <div className="mb-5 bg-danger-soft border border-danger-line text-danger-ink text-xs p-3.5 rounded-xl leading-relaxed">
                {error}
              </div>
            )}

            <form onSubmit={activeModal === 'create' ? handleCreateSubmit : handleEditSubmit} className="space-y-5">
              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">
                  Dashboard Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-3 px-4 text-text-main placeholder-slate-400 sm:text-sm"
                  placeholder="Sales Dashboard"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">
                  Connected Database (Data Source)
                </label>
                <select
                  value={dataSourceId}
                  onChange={(e) => setDataSourceId(e.target.value)}
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-3 px-4 text-text-main sm:text-sm"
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
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">
                  Description
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-3 px-4 text-text-main placeholder-slate-400 sm:text-sm h-28 resize-none"
                  placeholder="Description of the database dashboard content"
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
                  {activeModal === 'create' ? 'Create Dashboard' : 'Save Changes'}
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
