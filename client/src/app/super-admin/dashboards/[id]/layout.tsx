'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { ArrowLeft, Sparkles, ExternalLink, Loader2, Check, AlertCircle, Pencil, RotateCcw } from 'lucide-react';
import api from '@/lib/api';
import { getApiErrorMessage } from '@/lib/types';
import ConfirmationModal from '@/components/ConfirmationModal';
import { DashboardConfigContext, DashboardConfigResponse } from './DashboardConfigContext';

interface DirtyEntry {
  dirty: boolean;
  onDiscard?: () => void;
}

export default function DashboardConfigLayout({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const dashboardId = params.id as string;

  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerErr, setBannerErr] = useState('');
  const [lastBackupRevisionId, setLastBackupRevisionId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [dirtyEntries, setDirtyEntries] = useState<Record<string, DirtyEntry>>({});
  const dirtyCallbacksRef = useRef<Record<string, (() => void) | undefined>>({});
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  const { data: dashboard, isLoading: dl, isError, refetch } = useQuery<DashboardConfigResponse>({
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
      api.post<{ pagesCreated: number; widgetsCreated: number; revisionId?: string | null }>(
        `/dashboards/${dashboardId}/auto-generate`,
        { replaceExisting: true }
      ),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-revisions', dashboardId] });
      setBannerErr('');
      if (res.data.revisionId) {
        setLastBackupRevisionId(res.data.revisionId);
        setBannerMsg(
          `Regenerated ${res.data.pagesCreated} visual pages (${res.data.widgetsCreated} widgets). Previous layout was saved.`
        );
        return;
      }
      setLastBackupRevisionId(null);
      setBannerMsg(
        `Generated ${res.data.pagesCreated} visual pages (${res.data.widgetsCreated} widgets)! Redirecting to Power BI view...`
      );
      setTimeout(() => {
        router.push(`/admin/dashboard/${dashboardId}`);
      }, 600);
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to auto-generate visual dashboard'));
      setBannerMsg('');
    }
  });

  const restoreRevisionMutation = useMutation({
    mutationFn: (revisionId: string) =>
      api.post<{ pagesRestored: number; widgetsRestored: number }>(
        `/dashboards/${dashboardId}/revisions/${revisionId}/restore`
      ),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-revisions', dashboardId] });
      setLastBackupRevisionId(null);
      setBannerErr('');
      setBannerMsg(
        `Restored previous layout (${res.data.pagesRestored} pages, ${res.data.widgetsRestored} widgets).`
      );
    },
    onError: (err: unknown) => {
      setBannerErr(getApiErrorMessage(err, 'Failed to restore previous layout'));
    }
  });

  const setDirtyState = useCallback((sectionKey: string, dirty: boolean, onDiscard?: () => void) => {
    dirtyCallbacksRef.current[sectionKey] = onDiscard;
    setDirtyEntries((prev) => {
      const existing = prev[sectionKey];
      if (existing?.dirty === dirty) return prev;
      if (!dirty && !existing) return prev;
      const next = { ...prev };
      if (dirty) {
        next[sectionKey] = { dirty: true };
      } else {
        delete next[sectionKey];
      }
      return next;
    });
  }, []);

  const hasUnsavedChanges = useMemo(
    () => Object.values(dirtyEntries).some((entry) => entry.dirty),
    [dirtyEntries]
  );

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedChanges]);

  const navigateWithDraftGuard = useCallback(
    (href: string) => {
      if (hasUnsavedChanges) {
        setPendingHref(href);
        return;
      }
      router.push(href);
    },
    [hasUnsavedChanges, router]
  );

  const handleGuardedLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (hasUnsavedChanges) {
      e.preventDefault();
      setPendingHref(href);
    }
  };

  const confirmLeaveWithDiscard = () => {
    const target = pendingHref;
    Object.entries(dirtyEntries).forEach(([key, entry]) => {
      if (entry.dirty) {
        dirtyCallbacksRef.current[key]?.();
      }
    });
    setDirtyEntries({});
    setPendingHref(null);
    if (target) {
      router.push(target);
    }
  };

  const contextValue = useMemo(
    () => ({
      dashboardId,
      dashboard,
      refetch,
      setDirtyState,
      hasUnsavedChanges,
      navigateWithDraftGuard
    }),
    [dashboardId, dashboard, refetch, setDirtyState, hasUnsavedChanges, navigateWithDraftGuard]
  );

  if (dl) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
      </div>
    );
  }

  if (isError || !dashboard) {
    return (
      <div className="space-y-4 rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
        <p className="font-semibold">Could not load dashboard settings.</p>
        <Link href="/super-admin/dashboards" className="inline-flex items-center gap-1.5 font-bold underline">
          <ArrowLeft className="h-4 w-4" /> Back to Dashboards
        </Link>
      </div>
    );
  }

  const baseHref = `/super-admin/dashboards/${dashboardId}`;
  const dataModelHref = `${baseHref}/data-model`;
  const reportsHref = `${baseHref}/reports`;

  const isDataModelActive = pathname.startsWith(dataModelHref);
  const isReportsActive = pathname.startsWith(reportsHref);
  const isConnectionActive = !isDataModelActive && !isReportsActive;

  const sections = [
    { id: 'connection', label: 'Connection', href: baseHref, active: isConnectionActive },
    {
      id: 'data-model',
      label: `Data Model (${dashboard?.models?.length || 0})`,
      href: dataModelHref,
      active: isDataModelActive
    },
    { id: 'reports', label: 'Report Builder', href: reportsHref, active: isReportsActive }
  ];

  return (
    <DashboardConfigContext.Provider value={contextValue}>
      <div className="space-y-8 pb-12">
        {/* Shared Dashboard Header */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-center gap-4">
            <Link
              href="/super-admin/dashboards"
              onClick={(e) => handleGuardedLinkClick(e, '/super-admin/dashboards')}
              aria-label="Back to dashboards"
              className="p-3 bg-white border border-card-border rounded-xl hover:bg-slate-50 text-text-muted hover:text-text-main transition-all shadow-sm"
            >
              <ArrowLeft className="h-4.5 w-4.5" />
            </Link>
            <div>
              <span className="text-[10px] font-bold text-text-muted uppercase tracking-widest font-mono">
                Dashboard Settings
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
                    aria-label="Rename dashboard"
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
              onClick={(e) => handleGuardedLinkClick(e, `/admin/dashboard/${dashboardId}`)}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-xs font-bold text-white shadow-md"
            >
              <ExternalLink className="h-4 w-4" />
              Open Visual Dashboard
            </Link>
          </div>
        </div>

        {bannerMsg && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-2 font-semibold">
            <div className="flex items-center gap-2">
              <Check className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>{bannerMsg}</span>
            </div>
            {lastBackupRevisionId && (
              <button
                type="button"
                disabled={restoreRevisionMutation.isPending}
                onClick={() => restoreRevisionMutation.mutate(lastBackupRevisionId)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-emerald-300 px-3 py-1.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {restoreRevisionMutation.isPending ? 'Restoring...' : 'Restore Previous Layout'}
              </button>
            )}
          </div>
        )}
        {bannerErr && (
          <div className="bg-red-50 border border-red-200 text-red-800 text-xs p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-2 font-semibold">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
              <span>{bannerErr}</span>
            </div>
            {autoGenerateMutation.isError && (
              <button
                type="button"
                disabled={autoGenerateMutation.isPending}
                onClick={() => autoGenerateMutation.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-red-300 px-3 py-1.5 text-xs font-bold text-red-900 hover:bg-red-100 cursor-pointer disabled:opacity-50"
              >
                Retry Auto-Generate
              </button>
            )}
          </div>
        )}

        {/* URL-driven Section Navigation */}
        <nav aria-label="Dashboard settings sections" className="flex flex-wrap border-b border-card-border gap-6 select-none">
          {sections.map((section) => (
            <Link
              key={section.id}
              href={section.href}
              onClick={(e) => handleGuardedLinkClick(e, section.href)}
              aria-current={section.active ? 'page' : undefined}
              className={`pb-4 text-sm font-bold tracking-wide border-b-2 transition-all ${
                section.active
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-text-muted hover:text-text-main'
              }`}
            >
              {section.label}
            </Link>
          ))}
        </nav>

        {children}

        <ConfirmationModal
          isOpen={pendingHref !== null}
          title="Unsaved Draft Changes"
          message="You have unsaved changes in this section. Leaving now will discard your unsaved draft."
          confirmLabel="Discard & Leave"
          cancelLabel="Stay Here"
          variant="danger"
          onConfirm={confirmLeaveWithDiscard}
          onCancel={() => setPendingHref(null)}
        />
      </div>
    </DashboardConfigContext.Provider>
  );
}
