'use client';

import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import api from '@/lib/api';
import { DataSourceSummary, getApiErrorMessage } from '@/lib/types';
import { Server, Plus, Trash2, RefreshCw, ArrowRight, Check, AlertCircle, Pin, Search } from 'lucide-react';
import ConnectDatabaseWizard from '@/components/ConnectDatabaseWizard';
import ConfirmationModal from '@/components/ConfirmationModal';
import { usePinnedSources } from '@/lib/pinnedSources';

export default function DataSourcesPage() {
  const queryClient = useQueryClient();
  const pins = usePinnedSources();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerErr, setBannerErr] = useState('');
  const [search, setSearch] = useState('');
  const [nowMs] = useState(() => Date.now());
  const [confirmConfig, setConfirmConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });

  const { data: dataSources, isLoading } = useQuery<DataSourceSummary[]>({
    queryKey: ['data-sources'],
    queryFn: () => api.get<DataSourceSummary[]>('/data-sources').then(res => res.data)
  });

  const syncMutation = useMutation({
    mutationFn: (id: string) =>
      api.post<{ tableCount: number; autoLinkedCount: number }>(`/data-sources/${id}/introspect`),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      setBannerMsg(
        `Synced ${res.data.tableCount} tables and auto-linked ${res.data.autoLinkedCount} relationships.`
      );
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to introspect database'));
      setBannerMsg('');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/data-sources/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      setBannerMsg('Data source deleted.');
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to delete data source'));
      setBannerMsg('');
    }
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-text-main tracking-tight">Connected Data Sources</h1>
          <p className="text-text-muted mt-1.5 text-sm font-medium">
            Manage all MySQL database connections. Share a single database across multiple dashboards.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative sm:w-64">
            <Search className="h-4 w-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter databases..."
              className="w-full rounded-xl border border-card-border bg-card-bg pl-9 pr-3 py-2.5 text-xs text-text-main shadow-xs"
            />
          </div>
          <button
            type="button"
            onClick={() => setWizardOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-3 text-sm font-bold text-on-accent shadow-lg shadow-accent/20 transition-all cursor-pointer"
          >
            <Plus className="h-4.5 w-4.5" />
            Connect New Database
          </button>
        </div>
      </div>

      {bannerMsg && (
        <div className="bg-success-soft border border-success-line text-success-ink text-sm p-4 rounded-xl flex items-center gap-2.5 font-semibold">
          <Check className="h-4.5 w-4.5 text-success shrink-0" />
          <span>{bannerMsg}</span>
        </div>
      )}
      {bannerErr && (
        <div className="bg-danger-soft border border-danger-line text-danger-ink text-sm p-4 rounded-xl flex items-center gap-2.5 font-semibold">
          <AlertCircle className="h-4.5 w-4.5 text-danger shrink-0" />
          <span>{bannerErr}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
        {(() => {
          const q = search.trim().toLowerCase();
          const filteredSources = (dataSources || []).filter(ds =>
            !q || `${ds.name} ${ds.database} ${ds.host} ${ds.domainHint || ''}`.toLowerCase().includes(q)
          );
          if (filteredSources.length === 0) {
            return (
              <div className="col-span-full bg-card-bg border border-dashed border-card-border rounded-3xl p-14 text-center space-y-3">
                <Server className="h-10 w-10 text-accent mx-auto" />
                <p className="text-base font-bold text-text-main">
                  {dataSources && dataSources.length > 0 ? 'No data sources match your search' : 'No databases connected yet'}
                </p>
                {(!dataSources || dataSources.length === 0) && (
                  <p className="text-xs text-text-muted max-w-md mx-auto">
                    Use the Connect New Database wizard to add your MySQL databases and auto-discover tables &amp; relations.
                  </p>
                )}
              </div>
            );
          }
          return filteredSources.map((ds) => {
            const syncAgeDays = ds.lastSyncedAt
              ? Math.floor((nowMs - new Date(ds.lastSyncedAt).getTime()) / (24 * 60 * 60 * 1000))
              : null;
            const isStaleSync = syncAgeDays === null || syncAgeDays > 7;
            return (
              <div
                key={ds.id}
                className="bg-card-bg border border-card-border rounded-2xl p-6 shadow-md flex flex-col justify-between gap-5"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-3 bg-success-soft text-success rounded-2xl border border-success-line shrink-0">
                        <Server className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-black text-text-main truncate">{ds.name}</h3>
                        <p className="text-xs font-mono text-text-muted truncate">
                          {ds.host}:{ds.port}
                        </p>
                      </div>
                    </div>
                    <span className="text-[10px] font-bold uppercase px-2.5 py-1 rounded-full bg-surface-hover text-text-main border border-card-border shrink-0">
                      {ds.domainHint || 'auto'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                    <span
                      className={`rounded-full border px-2 py-0.5 ${
                        ds.aiExternalConsent
                          ? 'bg-accent-soft border-accent-line text-accent-ink'
                          : 'bg-surface-subtle border-card-border text-text-muted'
                      }`}
                    >
                      {ds.aiExternalConsent ? 'AI Schema: On' : 'AI Schema: Local'}
                    </span>
                    <span className="rounded-full bg-surface-subtle border border-card-border px-2 py-0.5 text-text-main">
                      {ds.rulesetRuleCount ?? 0} rules
                    </span>
                    {isStaleSync && (
                      <span className="rounded-full bg-warning-soft border border-warning-line px-2 py-0.5 text-warning-ink">
                        {syncAgeDays === null ? 'Never synced' : `Synced ${syncAgeDays}d ago`}
                      </span>
                    )}
                  </div>

                  <div className="bg-surface-subtle rounded-2xl p-3.5 border border-card-border text-xs space-y-2 font-mono">
                    <div className="flex justify-between">
                      <span className="text-text-muted font-bold uppercase text-[10px]">Database:</span>
                      <span className="font-bold text-success-ink">{ds.database}</span>
                    </div>
                    <div className="flex justify-between border-t border-card-border pt-2">
                      <span className="text-text-muted font-bold uppercase text-[10px]">Tables / Links:</span>
                      <span className="font-bold text-text-main">
                        {ds._count?.models ?? 0} tables · {ds._count?.relations ?? 0} links
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-card-border pt-2">
                      <span className="text-text-muted font-bold uppercase text-[10px]">Dashboards:</span>
                      <span className="font-bold text-accent">{ds._count?.dashboards ?? 0}</span>
                    </div>
                  </div>
                </div>

                <div className="border-t border-card-border pt-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label={`Pin ${ds.name} to sidebar`}
                      aria-pressed={pins?.ids.includes(ds.id) ?? false}
                      title={pins?.ids.includes(ds.id) ? 'Unpin from sidebar' : 'Pin to sidebar'}
                      disabled={!pins?.ready}
                      onClick={() => pins?.toggle(ds.id)}
                      className="rounded-xl border border-card-border p-2.5 text-text-muted hover:bg-surface-subtle aria-pressed:border-accent-line aria-pressed:bg-accent-soft aria-pressed:text-accent-ink disabled:opacity-50"
                    >
                      <Pin aria-hidden="true" className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => syncMutation.mutate(ds.id)}
                      disabled={syncMutation.isPending}
                      title="Re-scan database schema & discover relations"
                      className="p-2.5 rounded-xl border border-card-border bg-card-bg hover:bg-surface-subtle text-text-muted hover:text-accent cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`h-4 w-4 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmConfig({
                          isOpen: true,
                          title: 'Delete Data Source',
                          message: `Delete "${ds.name}"? Dashboards linked to it will lose their DB connection until re-linked.`,
                          onConfirm: () => {
                            deleteMutation.mutate(ds.id);
                            setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                          }
                        })
                      }
                      className="p-2.5 rounded-xl border border-danger-line bg-danger-soft hover:bg-danger-subtle text-danger cursor-pointer"
                      title="Delete data source"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  <Link
                    href={`/super-admin/data-sources/${ds.id}`}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent hover:bg-accent-hover text-on-accent px-4 py-2.5 text-xs font-bold shadow-sm transition-all"
                  >
                    Manage &amp; Scan
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            );
          });
        })()}
      </div>

      <ConnectDatabaseWizard isOpen={wizardOpen} onClose={() => setWizardOpen(false)} />
      <ConfirmationModal
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        message={confirmConfig.message}
        variant="danger"
        confirmLabel="Delete"
        onConfirm={confirmConfig.onConfirm}
        onCancel={() => setConfirmConfig(prev => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
