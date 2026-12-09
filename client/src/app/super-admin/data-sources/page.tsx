'use client';

import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import api from '@/lib/api';
import { DataSourceSummary, getApiErrorMessage } from '@/lib/types';
import { Server, Plus, Trash2, RefreshCw, ArrowRight, Check, AlertCircle } from 'lucide-react';
import ConnectDatabaseWizard from '@/components/ConnectDatabaseWizard';
import ConfirmationModal from '@/components/ConfirmationModal';

export default function DataSourcesPage() {
  const queryClient = useQueryClient();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerErr, setBannerErr] = useState('');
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
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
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

        <button
          type="button"
          onClick={() => setWizardOpen(true)}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 px-5 py-3 text-sm font-bold text-white shadow-lg shadow-indigo-600/20 transition-all cursor-pointer"
        >
          <Plus className="h-4.5 w-4.5" />
          Connect New Database
        </button>
      </div>

      {bannerMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm p-4 rounded-xl flex items-center gap-2.5 font-semibold">
          <Check className="h-4.5 w-4.5 text-emerald-600 shrink-0" />
          <span>{bannerMsg}</span>
        </div>
      )}
      {bannerErr && (
        <div className="bg-red-50 border border-red-200 text-red-800 text-sm p-4 rounded-xl flex items-center gap-2.5 font-semibold">
          <AlertCircle className="h-4.5 w-4.5 text-red-600 shrink-0" />
          <span>{bannerErr}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
        {dataSources && dataSources.length > 0 ? (
          dataSources.map((ds) => (
            <div
              key={ds.id}
              className="bg-white border border-card-border rounded-2xl p-6 shadow-md flex flex-col justify-between gap-5"
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-100 shrink-0">
                      <Server className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-black text-text-main truncate">{ds.name}</h3>
                      <p className="text-xs font-mono text-text-muted truncate">
                        {ds.host}:{ds.port}
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] font-bold uppercase px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 border border-card-border shrink-0">
                    {ds.domainHint || 'auto'}
                  </span>
                </div>

                <div className="bg-slate-50 rounded-2xl p-3.5 border border-card-border text-xs space-y-2 font-mono">
                  <div className="flex justify-between">
                    <span className="text-slate-400 font-bold uppercase text-[10px]">Database:</span>
                    <span className="font-bold text-emerald-700">{ds.database}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-2">
                    <span className="text-slate-400 font-bold uppercase text-[10px]">Tables / Links:</span>
                    <span className="font-bold text-text-main">
                      {ds._count?.models ?? 0} tables · {ds._count?.relations ?? 0} links
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-2">
                    <span className="text-slate-400 font-bold uppercase text-[10px]">Dashboards:</span>
                    <span className="font-bold text-indigo-600">{ds._count?.dashboards ?? 0}</span>
                  </div>
                </div>
              </div>

              <div className="border-t border-card-border pt-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => syncMutation.mutate(ds.id)}
                    disabled={syncMutation.isPending}
                    title="Re-scan database schema & discover relations"
                    className="p-2.5 rounded-xl border border-card-border bg-white hover:bg-slate-50 text-text-muted hover:text-indigo-600 cursor-pointer disabled:opacity-50"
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
                    className="p-2.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer"
                    title="Delete data source"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                <Link
                  href={`/super-admin/data-sources/${ds.id}`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2.5 text-xs font-bold shadow-sm transition-all"
                >
                  Manage & Scan
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          ))
        ) : (
          <div className="col-span-full bg-white border border-dashed border-card-border rounded-3xl p-14 text-center space-y-3">
            <Server className="h-10 w-10 text-indigo-500 mx-auto" />
            <p className="text-base font-bold text-text-main">No databases connected yet</p>
            <p className="text-xs text-text-muted max-w-md mx-auto">
              Use the Connect New Database wizard to add your MySQL databases and auto-discover tables & relations.
            </p>
          </div>
        )}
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
