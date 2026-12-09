'use client';

import React, { useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import { ArrowLeft, Sparkles, ExternalLink, Loader2, Check, AlertCircle, Pencil } from 'lucide-react';
import Link from 'next/link';
import ConnectionTab from './components/ConnectionTab';
import PrismaTab from './components/PrismaTab';
import SchemaTab from './components/SchemaTab';
import RelationsTab from './components/RelationsTab';
import ReportsTab from './components/ReportsTab';
import { SchemaModelMeta, TableRelationMeta, getApiErrorMessage } from '@/lib/types';

interface DashboardConfigResponse {
  id: string;
  name: string;
  description?: string | null;
  dataSource?: {
    id: string;
    name: string;
    database: string;
    currencySymbol?: string;
    relations?: TableRelationMeta[];
  } | null;
  connection?: { host: string; port: number; username: string; database: string; sslEnabled: boolean } | null;
  models?: SchemaModelMeta[];
}

export default function DashboardConfig() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const dashboardId = params.id as string;

  const initialTab = searchParams.get('tab');
  const validInitialTab =
    initialTab === 'prisma' || initialTab === 'schema' || initialTab === 'relations' || initialTab === 'reports'
      ? initialTab
      : 'connection';

  const [activeTab, setActiveTab] = useState<'connection' | 'prisma' | 'schema' | 'relations' | 'reports'>(validInitialTab);
  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerErr, setBannerErr] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  const { data: dashboard, isLoading: dl, refetch } = useQuery<DashboardConfigResponse>({
    queryKey: ['dashboard', dashboardId],
    queryFn: () => api.get<DashboardConfigResponse>(`/dashboards/${dashboardId}`).then(res => res.data)
  });

  const renameMutation = useMutation({
    mutationFn: (nextName: string) => api.put(`/dashboards/${dashboardId}`, { name: nextName }),
    onSuccess: () => {
      setRenaming(false);
      refetch();
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      setBannerMsg('Dashboard name updated.');
      setBannerErr('');
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to rename dashboard'));
    }
  });

  const autoGenerateMutation = useMutation({
    mutationFn: () =>
      api.post<{ pagesCreated: number; widgetsCreated: number }>(`/dashboards/${dashboardId}/auto-generate`, {
        replaceExisting: true
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      setBannerMsg(
        `Generated ${res.data.pagesCreated} visual pages (${res.data.widgetsCreated} widgets)! Redirecting to Power BI view...`
      );
      setBannerErr('');
      setTimeout(() => {
        router.push(`/admin/dashboard/${dashboardId}`);
      }, 600);
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to auto-generate visual dashboard'));
      setBannerMsg('');
    }
  });

  if (dl) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-12">
      {/* Header breadcrumb + Power BI quick actions */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-4">
          <Link
            href="/super-admin/dashboards"
            className="p-3 bg-white border border-card-border rounded-xl hover:bg-slate-50 text-text-muted hover:text-text-main transition-all shadow-sm"
          >
            <ArrowLeft className="h-4.5 w-4.5" />
          </Link>
          <div>
            <span className="text-[10px] font-bold text-text-muted uppercase tracking-widest font-mono">
              Advanced Dashboard Settings
            </span>
            {renaming ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (renameDraft.trim()) renameMutation.mutate(renameDraft.trim());
                }}
                className="flex flex-wrap items-center gap-2 mt-1"
              >
                <input
                  type="text"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  className="rounded-xl border border-indigo-300 bg-white px-3 py-1.5 text-lg font-bold text-text-main min-w-60"
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={renameMutation.isPending || !renameDraft.trim()}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setRenaming(false)}
                  className="px-3 py-1.5 rounded-xl bg-white border border-card-border text-xs font-bold text-text-muted cursor-pointer"
                >
                  Cancel
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-2 mt-1">
                <h1 className="text-2xl sm:text-3xl font-black text-text-main tracking-tight">{dashboard?.name}</h1>
                <button
                  type="button"
                  onClick={() => {
                    setRenameDraft(dashboard?.name || '');
                    setRenaming(true);
                  }}
                  title="Rename dashboard"
                  className="p-1.5 rounded-lg text-text-muted hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={autoGenerateMutation.isPending || !(dashboard?.models && dashboard.models.length > 0)}
            onClick={() => autoGenerateMutation.mutate()}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 px-4 py-2.5 text-xs font-bold text-white shadow-md cursor-pointer disabled:opacity-50"
          >
            {autoGenerateMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {autoGenerateMutation.isPending ? 'Generating Visuals...' : 'Auto-Generate Power BI Dashboard'}
          </button>

          <Link
            href={`/admin/dashboard/${dashboardId}`}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-xs font-bold text-white shadow-md"
          >
            <ExternalLink className="h-4 w-4" />
            Open Visual Dashboard
          </Link>
        </div>
      </div>

      {bannerMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs p-3.5 rounded-xl flex items-center gap-2 font-semibold">
          <Check className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{bannerMsg}</span>
        </div>
      )}
      {bannerErr && (
        <div className="bg-red-50 border border-red-200 text-red-800 text-xs p-3.5 rounded-xl flex items-center gap-2 font-semibold">
          <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          <span>{bannerErr}</span>
        </div>
      )}

      {/* Tabs list */}
      <div className="flex flex-wrap border-b border-card-border gap-6 select-none">
        {[
          { id: 'connection' as const, label: 'MySQL Connection' },
          { id: 'prisma' as const, label: 'Upload Prisma Schema' },
          { id: 'schema' as const, label: `Configure Visible Tables (${dashboard?.models?.length || 0})` },
          { id: 'relations' as const, label: 'Table Relations' },
          { id: 'reports' as const, label: 'Custom Reports Builder' }
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`pb-4 text-sm font-bold tracking-wide border-b-2 transition-all cursor-pointer ${
              activeTab === tab.id
                ? 'border-indigo-600 text-indigo-600'
                : 'border-transparent text-text-muted hover:text-text-main'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'connection' && (
        <ConnectionTab dashboardId={dashboardId} dashboard={dashboard} refetch={refetch} />
      )}
      {activeTab === 'prisma' && (
        <PrismaTab dashboardId={dashboardId} refetch={refetch} />
      )}
      {activeTab === 'schema' && (
        <SchemaTab dashboardId={dashboardId} dashboard={dashboard} refetch={refetch} />
      )}
      {activeTab === 'relations' && (
        <RelationsTab dashboardId={dashboardId} dashboard={dashboard} />
      )}
      {activeTab === 'reports' && (
        <ReportsTab dashboardId={dashboardId} dashboard={dashboard} />
      )}
    </div>
  );
}
