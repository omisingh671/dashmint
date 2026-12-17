'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { ArrowLeft, Sparkles, ExternalLink, Loader2, Check, AlertCircle, Pencil, RotateCcw, Command, Terminal, Search, X } from 'lucide-react';
import api from '@/lib/api';
import { getApiErrorMessage } from '@/lib/types';
import ConfirmationModal from '@/components/ConfirmationModal';
import { DashboardConfigContext, DashboardConfigResponse } from './DashboardConfigContext';
import { useTechnicalMode } from '@/lib/technicalMode';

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
  const [technicalMode, setTechnicalMode] = useTechnicalMode();
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpQuery, setJumpQuery] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setJumpQuery('');
        setJumpOpen(v => !v);
      } else if (e.key === 'Escape') {
        setJumpOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
    { id: 'connection', label: '1. Data Source', href: baseHref, active: isConnectionActive },
    {
      id: 'data-model',
      label: `2. Tables & Rules (${dashboard?.models?.length || 0})`,
      href: dataModelHref,
      active: isDataModelActive
    },
    { id: 'recommendations', label: '3. AI Suggestions', href: recsHref, active: isRecsActive },
    { id: 'reports', label: 'Reports', href: reportsHref, active: isReportsActive },
    { id: 'access', label: '4. Team Access', href: accessHref, active: isAccessActive }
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

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setTechnicalMode(v => !v)}
              title="Keep SQL, JSON, and Advanced Rules expanded across screens"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer transition-colors ${
                technicalMode
                  ? 'border-accent bg-accent-soft text-accent-ink'
                  : 'border-card-border bg-card-bg text-text-muted hover:text-text-main'
              }`}
            >
              <Terminal className="h-3.5 w-3.5" />
              Technical: {technicalMode ? 'On' : 'Off'}
            </button>

            <button
              type="button"
              onClick={() => {
                setJumpQuery('');
                setJumpOpen(true);
              }}
              title="Quick jump between technical sections and Data Source settings (Ctrl+K)"
              className="inline-flex items-center gap-1.5 rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-bold text-text-main hover:bg-surface-subtle cursor-pointer"
            >
              <Command className="h-3.5 w-3.5 text-accent" />
              Quick Jump
              <kbd className="hidden sm:inline rounded border border-card-border bg-surface-subtle px-1.5 py-0.5 text-[10px] font-mono text-text-muted">
                Ctrl+K
              </kbd>
            </button>

            <button
              type="button"
              disabled={autoGenerateMutation.isPending || !(dashboard?.models && dashboard.models.length > 0)}
              onClick={() => autoGenerateMutation.mutate()}
              className="inline-flex items-center gap-2 rounded-xl border border-accent-line bg-accent-soft hover:bg-accent-subtle active:scale-95 px-4 py-2.5 text-xs font-bold text-accent-ink shadow-xs cursor-pointer disabled:opacity-50"
            >
              {autoGenerateMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {autoGenerateMutation.isPending ? 'Generating Visuals...' : 'Auto-Generate Dashboard'}
            </button>

            <Link
              href={`/admin/dashboard/${dashboardId}`}
              onClick={(e) => handleGuardedLinkClick(e, `/admin/dashboard/${dashboardId}`)}
              className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover px-4 py-2.5 text-xs font-bold text-on-accent shadow-md"
            >
              <ExternalLink className="h-4 w-4" />
              View Live Dashboard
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

        {/* Guided 4-Step Quick-Start Bar for Non-Technical Admins */}
        <div className="rounded-2xl border border-card-border bg-surface-subtle/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-text-main">Quick Setup:</span>
            <Link
              href={baseHref}
              onClick={(e) => handleGuardedLinkClick(e, baseHref)}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold ${
                dashboard?.dataSource ? 'bg-success-soft text-success-ink border border-success-line' : 'bg-card-bg border border-card-border text-text-muted'
              }`}
            >
              {dashboard?.dataSource ? <Check className="h-3 w-3" /> : null}
              1. Connect Data
            </Link>
            <span aria-hidden="true" className="text-text-muted">→</span>
            <Link
              href={`${dataModelHref}?section=measures`}
              onClick={(e) => handleGuardedLinkClick(e, `${dataModelHref}?section=measures`)}
              className="inline-flex items-center gap-1 rounded-lg bg-card-bg border border-card-border px-2.5 py-1 font-semibold text-text-main hover:border-accent-line"
            >
              2. Auto-Clean Rules
            </Link>
            <span aria-hidden="true" className="text-text-muted">→</span>
            <span className="inline-flex items-center gap-1 rounded-lg bg-card-bg border border-card-border px-2.5 py-1 font-semibold text-text-main">
              3. Auto-Generate Charts
            </span>
            <span aria-hidden="true" className="text-text-muted">→</span>
            <Link
              href={accessHref}
              onClick={(e) => handleGuardedLinkClick(e, accessHref)}
              className="inline-flex items-center gap-1 rounded-lg bg-card-bg border border-card-border px-2.5 py-1 font-semibold text-text-main hover:border-accent-line"
            >
              4. Invite Team
            </Link>
          </div>
          <span className="text-[11px] text-text-muted">
            Most dashboards work in 2 clicks: Auto-Clean Rules → Auto-Generate Dashboard.
          </span>
        </div>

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

        {jumpOpen && (
          <div
            className="fixed inset-0 z-50 flex items-start justify-center pt-20 p-4 bg-scrim/50 backdrop-blur-xs"
            onClick={() => setJumpOpen(false)}
          >
            <div
              className="w-full max-w-lg rounded-2xl border border-card-border bg-card-bg shadow-2xl overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center gap-2.5 border-b border-card-border px-4 py-3 bg-surface-subtle">
                <div className="flex flex-1 items-center gap-2.5 rounded-xl border border-card-border bg-card-bg px-3 py-2 shadow-xs transition-all focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
                  <Search className="h-4 w-4 text-text-muted shrink-0" />
                  <input
                    type="text"
                    autoFocus
                    value={jumpQuery}
                    onChange={e => setJumpQuery(e.target.value)}
                    placeholder="Jump to Tables, Links, Rulesets, Restricted SQL, Custom SQL, AI Studio..."
                    className="w-full bg-transparent text-sm text-text-main placeholder:text-text-muted focus:outline-none focus-visible:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setJumpOpen(false)}
                  aria-label="Close quick jump"
                  className="p-1.5 rounded-lg text-text-muted hover:text-text-main hover:bg-surface-hover cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="max-h-80 overflow-y-auto p-2 space-y-1">
                {[
                  { group: 'Dashboard', label: '1. Data Source & Connection', href: baseHref },
                  { group: 'Data Model', label: `Visible Tables (${dashboard?.models?.length || 0})`, href: `${dataModelHref}?section=tables` },
                  { group: 'Data Model', label: 'Table Links & Foreign Keys', href: `${dataModelHref}?section=relations` },
                  { group: 'Data Model', label: 'Data Cleaning, Rulesets & KPIs', href: `${dataModelHref}?section=measures` },
                  { group: 'Data Model', label: 'Import Schema (Prisma)', href: `${dataModelHref}?section=prisma` },
                  { group: 'Studio', label: 'AI Suggestions & Draft Generation', href: recsHref },
                  { group: 'Reports', label: 'Custom SQL Studio (New Draft)', href: `${reportsHref}?draft=new&mode=sql` },
                  { group: 'Reports', label: 'Reports & Widget Inventory', href: reportsHref },
                  { group: 'Access', label: 'Team Access & Row Security', href: accessHref },
                  { group: 'Canvas', label: 'Live Visual Dashboard (Edit / SQL Trace)', href: `/admin/dashboard/${dashboardId}` },
                  ...(dashboard?.dataSource?.id
                    ? [
                        { group: 'Data Source', label: 'Source: Discovered Relations & Sampler', href: `/super-admin/data-sources/${dashboard.dataSource.id}?tab=relations` },
                        { group: 'Data Source', label: 'Source: Tables & Column Roles', href: `/super-admin/data-sources/${dashboard.dataSource.id}?tab=semantics` },
                        { group: 'Data Source', label: 'Source: Rulesets & Multi-Dashboard Recalibrate', href: `/super-admin/data-sources/${dashboard.dataSource.id}?tab=rulesets` },
                        { group: 'Data Source', label: 'Source: Restricted Custom SQL Policy', href: `/super-admin/data-sources/${dashboard.dataSource.id}?tab=sqlPolicy` }
                      ]
                    : [])
                ]
                  .filter(item => {
                    const q = jumpQuery.trim().toLowerCase();
                    if (!q) return true;
                    return item.label.toLowerCase().includes(q) || item.group.toLowerCase().includes(q);
                  })
                  .map(item => (
                    <button
                      key={item.href}
                      type="button"
                      onClick={() => {
                        setJumpOpen(false);
                        if (hasUnsavedChanges) navigateWithDraftGuard(item.href);
                        else router.push(item.href);
                      }}
                      className="w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs hover:bg-accent-soft hover:text-accent-ink cursor-pointer"
                    >
                      <span className="font-semibold text-text-main">{item.label}</span>
                      <span className="rounded border border-card-border bg-surface-subtle px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                        {item.group}
                      </span>
                    </button>
                  ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </DashboardConfigContext.Provider>
  );
}
