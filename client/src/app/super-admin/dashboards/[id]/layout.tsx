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
      api.post<{ pagesCreated: number; widgetsCreated: number; revisionId?: string | null; isDraft?: boolean }>(
        `/dashboards/${dashboardId}/auto-generate`,
        { replaceExisting: true, asDraft: true }
      ),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-revisions', dashboardId] });
      queryClient.invalidateQueries({ queryKey: ['analytics-workflow', dashboardId] });
      setBannerErr('');
      setLastBackupRevisionId(res.data.revisionId || null);
      setBannerMsg(
        `Generated ${res.data.pagesCreated} draft page(s) (${res.data.widgetsCreated} widgets)! Opening draft preview...`
      );
      setTimeout(() => {
        router.push(`/admin/dashboard/${dashboardId}`);
      }, 450);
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
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
      </div>
    );
  }

  if (isError || !dashboard) {
    return (
      <div className="space-y-4 rounded-2xl border border-danger-line bg-danger-soft p-6 text-sm text-danger-ink">
        <p className="font-semibold">Could not load dashboard settings.</p>
        <Link href="/super-admin/dashboards" className="inline-flex items-center gap-1.5 font-bold underline">
          <ArrowLeft className="h-4 w-4" /> Back to Dashboards
        </Link>
      </div>
    );
  }

  const baseHref = `/super-admin/dashboards/${dashboardId}`;
  const dataModelHref = `${baseHref}/data-model`;
  const recsHref = `${baseHref}/recommendations`;
  const reportsHref = `${baseHref}/reports`;
  const accessHref = `${baseHref}/access`;

  const isDataModelActive = pathname.startsWith(dataModelHref);
  const isRecsActive = pathname.startsWith(recsHref);
  const isReportsActive = pathname.startsWith(reportsHref);
  const isAccessActive = pathname.startsWith(accessHref);
  const isConnectionActive = !isDataModelActive && !isRecsActive && !isReportsActive && !isAccessActive;

  const sections = [
    { id: 'connection', label: 'Connection', href: baseHref, active: isConnectionActive },
    {
      id: 'data-model',
      label: `Data Model (${dashboard?.models?.length || 0})`,
      href: dataModelHref,
      active: isDataModelActive
    },
    { id: 'recommendations', label: 'AI Studio & Publish', href: recsHref, active: isRecsActive },
    { id: 'reports', label: 'Report Builder', href: reportsHref, active: isReportsActive },
    { id: 'access', label: 'Access & Sharing', href: accessHref, active: isAccessActive }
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
              className="p-3 bg-card-bg border border-card-border rounded-xl hover:bg-surface-subtle text-text-muted hover:text-text-main transition-all shadow-sm"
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
                    className="rounded-xl border border-accent-line bg-card-bg px-3 py-1.5 text-lg font-bold text-text-main min-w-60"
                    autoFocus
                  />
                  <button
                    type="submit"
                    disabled={renameMutation.isPending || !renameDraft.trim()}
                    className="px-3 py-1.5 rounded-xl bg-accent text-on-accent text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenaming(false)}
                    className="px-3 py-1.5 rounded-xl bg-card-bg border border-card-border text-xs font-bold text-text-muted cursor-pointer"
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
                    className="p-1.5 rounded-lg text-text-muted hover:text-accent hover:bg-accent-soft cursor-pointer"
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
              className="inline-flex items-center gap-2 rounded-xl bg-success hover:bg-success-ink active:scale-95 px-4 py-2.5 text-xs font-bold text-success-on shadow-md cursor-pointer disabled:opacity-50"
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
              className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover px-4 py-2.5 text-xs font-bold text-on-accent shadow-md"
            >
              <ExternalLink className="h-4 w-4" />
              Open Visual Dashboard
            </Link>
          </div>
        </div>

        {bannerMsg && (
          <div className="bg-success-soft border border-success-line text-success-ink text-xs p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-2 font-semibold">
            <div className="flex items-center gap-2">
              <Check className="h-4 w-4 text-success shrink-0" />
              <span>{bannerMsg}</span>
            </div>
            {lastBackupRevisionId && (
              <button
                type="button"
                disabled={restoreRevisionMutation.isPending}
                onClick={() => restoreRevisionMutation.mutate(lastBackupRevisionId)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-card-bg border border-success-line px-3 py-1.5 text-xs font-bold text-success-ink hover:bg-success-subtle cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {restoreRevisionMutation.isPending ? 'Restoring...' : 'Restore Previous Layout'}
              </button>
            )}
          </div>
        )}
        {bannerErr && (
          <div className="bg-danger-soft border border-danger-line text-danger-ink text-xs p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-2 font-semibold">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-danger shrink-0" />
              <span>{bannerErr}</span>
            </div>
            {autoGenerateMutation.isError && (
              <button
                type="button"
                disabled={autoGenerateMutation.isPending}
                onClick={() => autoGenerateMutation.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-card-bg border border-danger-line px-3 py-1.5 text-xs font-bold text-danger-ink hover:bg-danger-subtle cursor-pointer disabled:opacity-50"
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
                  ? 'border-accent text-accent'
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
