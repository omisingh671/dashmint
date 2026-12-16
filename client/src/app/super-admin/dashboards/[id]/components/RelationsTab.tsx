'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useQuery, useMutation } from '@tanstack/react-query';
import api from '@/lib/api';
import { Plus, Trash2, Check, Sparkles, Search, ExternalLink } from 'lucide-react';
import ConfirmationModal from '@/components/ConfirmationModal';
import { getApiErrorMessage, type RelationSuggestionItem, type SchemaModelMeta, type TableRelationMeta } from '@/lib/types';

interface RelationsTabProps {
  dashboardId: string;
  dashboard?: {
    models?: SchemaModelMeta[];
    dataSource?: { id: string; name: string; dashboards?: Array<{ id: string; name: string }> } | null;
  };
}

export default function RelationsTab({ dashboardId, dashboard }: RelationsTabProps) {
  // Relations states
  const [fromTable, setFromTable] = useState('');
  const [fromColumn, setFromColumn] = useState('');
  const [toTable, setToTable] = useState('');
  const [toColumn, setToColumn] = useState('');
  const [relationsSuccess, setRelationsSuccess] = useState('');
  const [relationsError, setRelationsError] = useState('');
  const [relSearch, setRelSearch] = useState('');

  // Auto-Suggest Relations states
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedSuggestions, setSelectedSuggestions] = useState<Record<number, boolean>>({});

  // Fetch Suggestions Query
  const { data: suggestions, isLoading: loadingSuggestions, refetch: refetchSuggestions } = useQuery<RelationSuggestionItem[]>({
    queryKey: ['relation-suggestions', dashboardId],
    queryFn: () => api.get<RelationSuggestionItem[]>(`/relations/${dashboardId}/suggestions`).then(res => res.data),
    enabled: showSuggestions
  });

  // Bulk Create Mutation
  const bulkCreateRelationsMutation = useMutation({
    mutationFn: (relsToCreate: RelationSuggestionItem[]) =>
      api.post<{ createdCount?: number }>(`/relations/${dashboardId}/bulk`, { relations: relsToCreate }),
    onSuccess: (res) => {
      refetchRelations();
      setShowSuggestions(false);
      setSelectedSuggestions({});
      setRelationsSuccess(`Successfully created ${res.data?.createdCount || 0} relationships.`);
      setRelationsError('');
    },
    onError: (err: unknown) => {
      setRelationsError(getApiErrorMessage(err, 'Failed to bulk create relationships'));
      setRelationsSuccess('');
    }
  });

  // Handle toggling select-all
  const handleSelectAll = (checked: boolean) => {
    if (!suggestions) return;
    const newSelected: Record<number, boolean> = {};
    if (checked) {
      suggestions.forEach((_, idx) => {
        newSelected[idx] = true;
      });
    }
    setSelectedSuggestions(newSelected);
  };

  // Toggle single suggestion
  const handleToggleSuggestion = (idx: number) => {
    setSelectedSuggestions(prev => ({
      ...prev,
      [idx]: !prev[idx]
    }));
  };

  // Run bulk creation submit
  const handleBulkSubmit = () => {
    if (!suggestions) return;
    const toCreate = suggestions.filter((_, idx) => !!selectedSuggestions[idx]);
    if (toCreate.length === 0) return;
    bulkCreateRelationsMutation.mutate(toCreate);
  };

  const selectedCount = suggestions ? suggestions.filter((_, idx) => !!selectedSuggestions[idx]).length : 0;
  const isAllSelected = suggestions && suggestions.length > 0 && selectedCount === suggestions.length;

  // Confirmation Modal state
  const [confirmConfig, setConfirmConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {}
  });

  // Fetch Relations
  const { data: relations, refetch: refetchRelations } = useQuery<TableRelationMeta[]>({
    queryKey: ['relations', dashboardId],
    queryFn: () => api.get<TableRelationMeta[]>(`/relations/${dashboardId}`).then(res => res.data)
  });

  const createRelationMutation = useMutation({
    mutationFn: (newRel: { fromTable: string; fromColumn: string; toTable: string; toColumn: string }) =>
      api.post(`/relations/${dashboardId}`, newRel),
    onSuccess: () => {
      refetchRelations();
      setFromTable('');
      setFromColumn('');
      setToTable('');
      setToColumn('');
      setRelationsSuccess('Relation added successfully.');
      setRelationsError('');
    },
    onError: (err: unknown) => {
      setRelationsError(getApiErrorMessage(err, 'Failed to create relation'));
      setRelationsSuccess('');
    }
  });

  const deleteRelationMutation = useMutation({
    mutationFn: (relationId: string) => api.delete(`/relations/${dashboardId}/${relationId}`),
    onSuccess: () => {
      refetchRelations();
      setRelationsSuccess('Relation deleted successfully.');
      setRelationsError('');
    },
    onError: (err: unknown) => {
      setRelationsError(getApiErrorMessage(err, 'Failed to delete relation'));
      setRelationsSuccess('');
    }
  });

  const handleRelationSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromTable || !fromColumn || !toTable || !toColumn) return;
    createRelationMutation.mutate({
      fromTable,
      fromColumn,
      toTable,
      toColumn
    });
  };

  return (
    <div className="space-y-6">
      <div className="bg-card-bg border border-card-border rounded-2xl p-6.5 shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-text-main">Add Manual logical relationship</h2>
            {dashboard?.dataSource && (
              <span className="rounded-full border border-info-line bg-info-soft px-2.5 py-0.5 text-[11px] font-bold text-info-ink">
                Data Source Scope ({dashboard.dataSource.name}
                {dashboard.dataSource.dashboards?.length
                  ? ` · ${dashboard.dataSource.dashboards.length} dashboard${dashboard.dataSource.dashboards.length === 1 ? '' : 's'}`
                  : ''})
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {dashboard?.dataSource?.id && (
              <Link
                href={`/super-admin/data-sources/${dashboard.dataSource.id}?tab=relations`}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-card-border bg-surface-subtle hover:bg-surface-hover text-text-main rounded-xl transition-all"
              >
                Smart Data-Sample Finder <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            )}
            <button
              type="button"
              onClick={() => {
                setShowSuggestions(true);
                refetchSuggestions();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-accent-line bg-accent-soft hover:bg-accent-subtle text-accent-ink rounded-xl transition-all cursor-pointer shadow-sm active:scale-95"
            >
              <Sparkles className="h-3.5 w-3.5" /> Auto-Suggest Relations
            </button>
          </div>
        </div>
        <p className="text-sm text-text-muted mt-1 mb-6">Overlay logical Joins between tables without creating physical foreign key constraints in the database. Saved links apply to the underlying Data Source.</p>

        {relationsSuccess && (
          <div className="bg-success-soft border border-success-line text-success-ink text-sm p-4 rounded-xl flex items-center gap-2.5 mb-5">
            <Check className="h-4.5 w-4.5 text-success shrink-0" />
            <span className="font-semibold leading-relaxed">{relationsSuccess}</span>
          </div>
        )}
        {relationsError && (
          <div className="bg-danger-soft border border-danger-line text-danger-ink text-sm p-4 rounded-xl leading-relaxed mb-5">
            {relationsError}
          </div>
        )}

        <form onSubmit={handleRelationSubmit} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Source Table</label>
            <select
              required
              value={fromTable}
              onChange={(e) => {
                setFromTable(e.target.value);
                setFromColumn('');
              }}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main sm:text-sm"
            >
              <option value="">Select Table</option>
              {dashboard?.models?.filter(m => m.isVisible).map(model => (
                <option key={model.id} value={model.name}>{model.displayName} ({model.name})</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Source Column</label>
            <select
              required
              disabled={!fromTable}
              value={fromColumn}
              onChange={(e) => setFromColumn(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main sm:text-sm disabled:opacity-50"
            >
              <option value="">Select Column</option>
              {dashboard?.models
                ?.find(m => m.name === fromTable)
                ?.fields?.filter(f => f.isVisible)
                .map(field => (
                  <option key={field.id} value={field.name}>{field.displayName} ({field.name})</option>
                ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Destination Table</label>
            <select
              required
              value={toTable}
              onChange={(e) => {
                setToTable(e.target.value);
                setToColumn('');
              }}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main sm:text-sm"
            >
              <option value="">Select Table</option>
              {dashboard?.models?.filter(m => m.isVisible).map(model => (
                <option key={model.id} value={model.name}>{model.displayName} ({model.name})</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Destination Column</label>
            <select
              required
              disabled={!toTable}
              value={toColumn}
              onChange={(e) => setToColumn(e.target.value)}
              className="block w-full rounded-xl border border-card-border bg-card-bg py-2.5 px-4 text-text-main sm:text-sm disabled:opacity-50"
            >
              <option value="">Select Column</option>
              {dashboard?.models
                ?.find(m => m.name === toTable)
                ?.fields?.filter(f => f.isVisible)
                .map(field => (
                  <option key={field.id} value={field.name}>{field.displayName} ({field.name})</option>
                ))}
            </select>
          </div>

          <div className="sm:col-span-4 flex justify-end">
            <button
              type="submit"
              disabled={createRelationMutation.isPending || !fromColumn || !toColumn}
              className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-2.5 text-sm font-bold text-on-accent shadow-md hover:shadow-lg transition-all cursor-pointer disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              Create Relationship
            </button>
          </div>
        </form>
      </div>

      <div className="bg-card-bg border border-card-border rounded-2xl p-6.5 shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <h2 className="text-lg font-bold text-text-main">
            Active Relationships ({relations ? relations.length : 0})
          </h2>
          {relations && relations.length > 0 && (
            <div className="relative sm:w-72">
              <Search className="h-4 w-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={relSearch}
                onChange={(e) => setRelSearch(e.target.value)}
                placeholder="Filter by table or column..."
                className="w-full rounded-xl border border-card-border bg-card-bg pl-9 pr-3 py-1.5 text-xs text-text-main"
              />
            </div>
          )}
        </div>

        {relations && relations.length > 0 ? (() => {
          const q = relSearch.trim().toLowerCase();
          const filteredRelations = q
            ? relations.filter((rel: { fromTable?: string; fromColumn?: string; toTable?: string; toColumn?: string }) =>
                `${rel.fromTable}.${rel.fromColumn} ${rel.toTable}.${rel.toColumn}`.toLowerCase().includes(q)
              )
            : relations;
          return filteredRelations.length === 0 ? (
            <div className="p-8 border border-dashed border-card-border bg-surface-subtle rounded-2xl text-center text-xs text-text-muted">
              No relationships match &ldquo;{relSearch}&rdquo;.
            </div>
          ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-card-border text-sm text-text-main">
              <thead>
                <tr className="text-[10px] text-text-muted font-bold uppercase tracking-widest text-left">
                  <th className="pb-3 w-1/3">Source (Foreign Key)</th>
                  <th className="pb-3 w-1/3">Destination (Primary Key)</th>
                  <th className="pb-3">Origin</th>
                  <th className="pb-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border font-medium">
                {filteredRelations.map((rel) => (
                  <tr key={rel.id} className="hover:bg-surface-subtle transition-colors">
                    <td className="py-3.5 font-mono text-xs">
                      <span className="text-text-main font-bold">{rel.fromTable}</span>
                      <span className="text-text-muted">.{rel.fromColumn}</span>
                    </td>
                    <td className="py-3.5 font-mono text-xs">
                      <span className="text-success-ink font-bold">{rel.toTable}</span>
                      <span className="text-text-muted">.{rel.toColumn}</span>
                    </td>
                    <td className="py-3.5">
                      {rel.isManual ? (
                        <span className="text-[10px] bg-warning-soft text-warning-ink border border-warning-line px-2 py-0.5 rounded font-bold uppercase tracking-wider">Manual</span>
                      ) : (
                        <span className="text-[10px] bg-accent-soft text-accent-ink border border-accent-line px-2 py-0.5 rounded font-bold uppercase tracking-wider">Database Introspected</span>
                      )}
                    </td>
                    <td className="py-3.5 text-right">
                      {rel.isManual && (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmConfig({
                              isOpen: true,
                              title: 'Delete Relationship',
                              message: 'Are you sure you want to delete this relationship?',
                              onConfirm: () => {
                                deleteRelationMutation.mutate(rel.id);
                                setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                              }
                            });
                          }}
                          disabled={deleteRelationMutation.isPending}
                          className="p-1.5 text-danger hover:bg-danger-soft rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="h-4.5 w-4.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          );
        })() : (
          <div className="p-12 border border-dashed border-card-border bg-surface-subtle rounded-2xl text-center text-text-muted font-medium">
            No database relationships detected or manually declared yet.
          </div>
        )}
      </div>

      <ConfirmationModal
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        message={confirmConfig.message}
        onConfirm={confirmConfig.onConfirm}
        onCancel={() => setConfirmConfig(prev => ({ ...prev, isOpen: false }))}
      />

      {showSuggestions && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim/60 backdrop-blur-xs">
          <div className="bg-card-bg border border-card-border rounded-2xl w-full max-w-2xl shadow-2xl p-6.5 space-y-5 flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between border-b border-card-border pb-4">
              <div>
                <h3 className="text-base font-bold text-text-main flex items-center gap-2">
                  <span className="p-1.5 bg-accent-soft border border-accent-line text-accent rounded-lg">✨</span>
                  Auto-Suggest Table Relations
                </h3>
                <p className="text-xs text-text-muted mt-1">
                  Dashmint analyzed table and column naming conventions to identify potential logical foreign key relationships.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSuggestions(false)}
                className="px-3 py-1.5 text-xs font-bold text-text-muted hover:text-text-main border border-card-border rounded-lg bg-card-bg hover:bg-surface-subtle transition-all cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="flex-1 overflow-y-auto min-h-62.5 pr-2">
              {loadingSuggestions ? (
                <div className="flex flex-col items-center justify-center py-16 gap-3 text-text-muted">
                  <div className="h-7 w-7 animate-spin rounded-full border-3 border-accent border-t-transparent"></div>
                  <span className="text-xs font-bold tracking-wide">Introspecting schema and identifying relations...</span>
                </div>
              ) : !suggestions || suggestions.length === 0 ? (
                <div className="text-center py-16 text-xs text-text-muted font-semibold">
                  No new relationship suggestions could be identified for this schema.
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between px-3 py-2 bg-surface-subtle rounded-xl border border-card-border">
                    <label className="flex items-center gap-2 text-xs font-bold text-text-main cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isAllSelected}
                        onChange={(e) => handleSelectAll(e.target.checked)}
                        className="h-4 w-4 rounded border-card-border text-accent focus:ring-focus cursor-pointer"
                      />
                      Select All Suggestions ({suggestions.length})
                    </label>
                    <span className="text-xs font-bold text-accent">{selectedCount} selected</span>
                  </div>

                  <div className="space-y-2.5 max-h-[45vh] overflow-y-auto pr-1">
                    {suggestions.map((sug, idx) => {
                      const isChecked = !!selectedSuggestions[idx];
                      return (
                        <div
                          key={idx}
                          onClick={() => handleToggleSuggestion(idx)}
                          className={`flex items-center gap-3.5 p-3.5 border rounded-xl shadow-xs transition-all cursor-pointer select-none ${
                            isChecked
                              ? 'border-accent-line bg-accent-soft/20'
                              : 'border-card-border hover:border-line-strong hover:bg-surface-subtle/50 bg-card-bg'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => {}} // toggled by parent div click
                            className="h-4 w-4 rounded border-card-border text-accent focus:ring-focus cursor-pointer shrink-0"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              {sug.confidence && (
                                <span
                                  className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                    sug.confidence === 'high'
                                      ? 'bg-success-subtle text-success-ink'
                                      : 'bg-warning-subtle text-warning-ink'
                                  }`}
                                >
                                  {sug.confidence}
                                </span>
                              )}
                              <span className="text-xs font-black text-text-main font-mono">{sug.fromTable}</span>
                              <span className="text-text-muted text-xs font-mono">.{sug.fromColumn}</span>
                              <span className="text-accent text-xs font-bold font-mono">➔</span>
                              <span className="text-success-ink text-xs font-black font-mono">{sug.toTable}</span>
                              <span className="text-text-muted text-xs font-mono">.{sug.toColumn}</span>
                            </div>
                            <div className="text-[10px] text-text-muted mt-1 font-semibold">
                              {sug.reason || `Links source ${sug.fromDisplayName} to target ${sug.toDisplayName}`}
                            </div>
                            {sug.samplePreview && (
                              <div className="text-[10px] text-text-muted mt-1 bg-surface-subtle border border-card-border rounded px-2 py-0.5 inline-block">
                                Example: <span className="font-mono">{sug.samplePreview.sourceValue}</span> →{' '}
                                <span className="font-bold text-text-main">{sug.samplePreview.targetLabel}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-card-border flex justify-between items-center shrink-0">
              <button
                type="button"
                onClick={() => setShowSuggestions(false)}
                className="px-5 py-2.5 text-xs font-bold text-text-muted hover:text-text-main border border-card-border rounded-xl bg-card-bg hover:bg-surface-subtle transition-all cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={selectedCount === 0 || bulkCreateRelationsMutation.isPending}
                onClick={handleBulkSubmit}
                className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-2.5 text-xs font-bold text-on-accent shadow-md hover:shadow-lg transition-all cursor-pointer disabled:opacity-50"
              >
                {bulkCreateRelationsMutation.isPending ? (
                  <>
                    <div className="h-3 w-3 animate-spin rounded-full border-2 border-on-accent border-t-transparent"></div>
                    Creating...
                  </>
                ) : (
                  `Create ${selectedCount} Selected Relations`
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
