'use client';

import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import {
  RefreshCw,
  BarChart3,
  Layers,
  Pencil,
  Eye,
  EyeOff,
  Plus,
  Trash2,
  ArrowLeft,
  ArrowRight,
  SlidersHorizontal,
  Sparkles,
  RotateCcw,
  AlertCircle,
  Check,
  Clock,
  Filter,
  Send,
  Code2,
  Copy,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Printer,
  X
} from 'lucide-react';
import { writeWidgetSqlStudioHandoff } from '@/lib/technicalMode';
import api from '@/lib/api';
import {
  DashboardPageModel,
  DashboardWidgetModel,
  SlicerConfig,
  WidgetFilter,
  WidgetLayoutConfig,
  WidgetQueryConfig,
  WidgetQueryResult,
  snapshotLabel,
  computeDatePresetRange,
  safeParseJson
} from '@/lib/biTypes';
import { SchemaModelMeta, TableRelationMeta, getApiErrorMessage } from '@/lib/types';
import { buildDashboardHistoryState, buildDashboardUrlQuery, parseDashboardUrlParams, readDashboardHistoryFilters } from '@/lib/biUrlState';
import { useBiFilterStore } from '@/store/biFilterStore';
import { AdminViewerContext } from '@/app/admin/AdminViewerContext';
import KpiCardWidget from './KpiCardWidget';
import ChartWidget from './ChartWidget';
import TableWidget from './TableWidget';
import SlicerBar from './SlicerBar';
import AiPromptBar from './AiPromptBar';
import WidgetEditorDrawer from './WidgetEditorDrawer';
import PageSlicerModal from './PageSlicerModal';
import ConfirmationModal from '@/components/ConfirmationModal';
import { discardDashboardDraft, loadMeasureRevisions, measureListKey, publishDashboardDraft } from '@/lib/semanticMeasures';

const COL_SPAN_CLASSES: Record<number, string> = {
  3: 'col-span-12 sm:col-span-6 xl:col-span-3',
  4: 'col-span-12 md:col-span-6 xl:col-span-4',
  6: 'col-span-12 lg:col-span-6',
  8: 'col-span-12 xl:col-span-8',
  9: 'col-span-12 xl:col-span-9',
  12: 'col-span-12'
};

const WIDTH_LABELS: Array<{ span: number; label: string }> = [
  { span: 3, label: '1/4' },
  { span: 4, label: '1/3' },
  { span: 6, label: '1/2' },
  { span: 8, label: '2/3' },
  { span: 9, label: '3/4' },
  { span: 12, label: 'Full' }
];

const HEIGHT_PX: Record<string, number> = {
  sm: 220,
  md: 280,
  lg: 360
};

interface PowerBiCanvasProps {
  dashboardId: string;
  dashboardName: string;
  databaseName?: string;
  lastSyncedAt?: string | null;
  currencySymbol?: string;
  pages: DashboardPageModel[];
  models: SchemaModelMeta[];
  relations: TableRelationMeta[];
  canExport: boolean;
  canReadDetail?: boolean;
  isSuperAdmin: boolean;
  headerActions?: React.ReactNode;
}

function formatSyncTimestamp(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return date.toLocaleDateString();
}

interface DashboardRevisionSummary {
  id: string;
  reason: string;
  createdAt: string;
  pageCount: number;
  widgetCount: number;
}

interface GenerationProposal {
  proposalId: string;
  qualityNotes?: string[];
  pages: Array<{ name: string; reasons?: string[]; candidates: Array<{ title: string; table: string }> }>;
  reviewedMeasure?: { name: string; revision: number; description: string; value: string | number };
}

type ViewerFilters = Pick<ReturnType<typeof useBiFilterStore.getState>,
  'dateRange' | 'roleDateRanges' | 'dropdownSelections' | 'crossFilter' | 'timeGrainOverrides'>;

export default function PowerBiCanvas({
  dashboardId,
  dashboardName,
  databaseName,
  lastSyncedAt,
  currencySymbol = '$',
  pages,
  models,
  relations,
  canExport,
  canReadDetail = true,
  isSuperAdmin,
  headerActions
}: PowerBiCanvasProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const viewerId = useContext(AdminViewerContext);
  const viewerScope = viewerId ? `${viewerId}:${dashboardId}` : null;
  const [editMode, setEditMode] = useState(false);
  const [previewAsViewer, setPreviewAsViewer] = useState(false);
  const effectiveSuperAdmin = isSuperAdmin && !previewAsViewer;
  const effectiveEditMode = effectiveSuperAdmin && editMode;
  const effectiveCanReadDetail = previewAsViewer ? false : canReadDetail;
  const measurePickerId = useId();
  const [reviewedMeasureRevisionId, setReviewedMeasureRevisionId] = useState('');
  const { data: measureRevisions } = useQuery({
    queryKey: measureListKey(dashboardId),
    queryFn: ({ signal }) => loadMeasureRevisions(dashboardId, signal),
    enabled: effectiveEditMode
  });
  const reviewedCounts = measureRevisions?.filter(item => item.definition.function === 'COUNT_DISTINCT') ?? [];
  const selectedReviewedCount = reviewedCounts.find(item => item.id === reviewedMeasureRevisionId);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<DashboardWidgetModel | null>(null);
  const [inspectedWidget, setInspectedWidget] = useState<DashboardWidgetModel | null>(null);
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null);
  const [renamePageValue, setRenamePageValue] = useState('');
  const [pageModalOpen, setPageModalOpen] = useState(false);
  const [filterNotice, setFilterNotice] = useState<string | null>(null);
  const [generationNotice, setGenerationNotice] = useState('');
  const [generationError, setGenerationError] = useState('');
  const [lastBackupRevisionId, setLastBackupRevisionId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    variant?: 'danger' | 'info';
    confirmLabel?: string;
    onConfirm: () => void;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });

  const urlState = useMemo(() => parseDashboardUrlParams(searchParams), [searchParams]);

  const draftPages = useMemo(() => pages.filter(p => p.isPublished === false), [pages]);
  const publishedPages = useMemo(() => pages.filter(p => p.isPublished !== false), [pages]);
  const visiblePages = useMemo(
    () => (previewAsViewer ? publishedPages : pages),
    [previewAsViewer, publishedPages, pages]
  );

  const activePage = useMemo(() => {
    if (visiblePages.length === 0) return null;
    return visiblePages.find(p => p.id === urlState.pageId) || visiblePages[0];
  }, [visiblePages, urlState.pageId]);

  const slicers = useMemo(
    () => safeParseJson<SlicerConfig[]>(activePage?.slicersJson, []),
    [activePage?.slicersJson]
  );

  const defaultDatePreset = useMemo(
    () => slicers.find(s => s.type === 'dateRange')?.defaultPreset || 'all',
    [slicers]
  );

  const widgets = useMemo(() => {
    if (!activePage) return [];
    return [...(activePage.widgets || [])].sort((a, b) => {
      const la = safeParseJson<WidgetLayoutConfig>(a.layoutJson, { colSpan: 6, order: 0 });
      const lb = safeParseJson<WidgetLayoutConfig>(b.layoutJson, { colSpan: 6, order: 0 });
      return (la.order ?? 0) - (lb.order ?? 0);
    });
  }, [activePage]);

  const activeDashboardId = useBiFilterStore((s) => s.activeDashboardId);
  const hydrateForDashboard = useBiFilterStore((s) => s.hydrateForDashboard);
  const dateRange = useBiFilterStore((s) => s.dateRange);
  const roleDateRanges = useBiFilterStore((s) => s.roleDateRanges);
  const dropdownSelections = useBiFilterStore((s) => s.dropdownSelections);
  const crossFilter = useBiFilterStore((s) => s.crossFilter);
  const timeGrainOverrides = useBiFilterStore((s) => s.timeGrainOverrides);
  const drillPaths = useBiFilterStore((s) => s.drillPaths);

  const pageRailRef = useRef<HTMLDivElement>(null);
  const pageTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (!activePage?.id) return;
    const rail = pageRailRef.current;
    const tab = pageTabRefs.current[activePage.id];
    if (!rail || !tab) return;

    const revealActivePage = () => {
      const left = rail.getBoundingClientRect().left + rail.clientLeft;
      const right = left + rail.clientWidth;
      const tabBounds = tab.getBoundingClientRect();
      if (tabBounds.left < left) rail.scrollLeft += tabBounds.left - left;
      else if (tabBounds.right > right) rail.scrollLeft += Math.ceil(tabBounds.right - right);
    };

    revealActivePage();
    const observer = new ResizeObserver(revealActivePage);
    observer.observe(rail);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [activePage?.id]);

  const pushViewerEntry = useCallback((page: DashboardPageModel, filters: ViewerFilters) => {
    if (!viewerScope) return;
    const hasRoleDates = Object.values(filters.roleDateRanges).some(range => range.from || range.to);
    const hasPrivateFilters = filters.crossFilter || hasRoleDates || Object.values(filters.dropdownSelections).some(values => values.length > 0);
    const key = hasPrivateFilters
      ? Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
      : undefined;
    const pageSlicers = safeParseJson<SlicerConfig[]>(page.slicersJson, []);
    const nextQuery = buildDashboardUrlQuery({
      pageId: page.id,
      defaultPageId: pages[0]?.id || '',
      defaultPreset: pageSlicers.find(s => s.type === 'dateRange')?.defaultPreset || 'all',
      dateRange: filters.dateRange,
      privateFilterKey: key,
      timeGrainOverrides: filters.timeGrainOverrides
    });
    const state = key ? buildDashboardHistoryState(viewerScope, key, {
      dropdownSelections: filters.dropdownSelections, crossFilter: filters.crossFilter,
      ...(hasRoleDates && { roleDateRanges: filters.roleDateRanges })
    }) : null;
    const href = nextQuery ? `${pathname}?${nextQuery}` : pathname;
    if (href !== `${window.location.pathname}${window.location.search}`) {
      window.history.pushState(state, '', href);
    }
  }, [pages, pathname, viewerScope]);

  useEffect(() => {
    if (!viewerScope) return;
    const hydratedDateRange = urlState.datePreset
      ? {
          preset: urlState.datePreset,
          ...(urlState.datePreset === 'custom'
            ? { from: urlState.dateFrom, to: urlState.dateTo }
            : computeDatePresetRange(urlState.datePreset))
        }
      : undefined;

    const privateFilters = readDashboardHistoryFilters(window.history.state, viewerScope, urlState.privateFilterKey);
    hydrateForDashboard(
      viewerScope,
      {
        dateRange: hydratedDateRange,
        ...privateFilters,
        timeGrainOverrides: urlState.timeGrainOverrides
      },
      defaultDatePreset
    );
    if (searchParams.has('dd') || searchParams.has('cf')) {
      const cleaned = new URLSearchParams(searchParams.toString());
      cleaned.delete('dd');
      cleaned.delete('cf');
      window.history.replaceState(privateFilters ? { dashmintFilters: window.history.state.dashmintFilters } : null, '', cleaned.size ? `${pathname}?${cleaned}` : pathname);
    }
    return useBiFilterStore.subscribe((state, previous) => {
      if (window.location.pathname !== pathname || state.activeDashboardId !== viewerScope ||
          previous.activeDashboardId !== viewerScope) return;
      if (state.dateRange === previous.dateRange && state.roleDateRanges === previous.roleDateRanges && state.dropdownSelections === previous.dropdownSelections &&
          state.crossFilter === previous.crossFilter && state.timeGrainOverrides === previous.timeGrainOverrides) return;
      const currentPageId = new URLSearchParams(window.location.search).get('page');
      const currentPage = visiblePages.find(page => page.id === currentPageId) ?? visiblePages[0];
      if (currentPage) pushViewerEntry(currentPage, state);
    });
  }, [viewerScope, urlState, searchParams, defaultDatePreset, hydrateForDashboard, pathname, visiblePages, pushViewerEntry]);

  const runtimeSlicers = useMemo<WidgetFilter[]>(() => {
    const list: WidgetFilter[] = [];
    for (const [index, dateSlicer] of slicers.filter(s => s.type === 'dateRange').entries()) {
      const range = index === 0 ? dateRange : roleDateRanges[dateSlicer.id];
      if (!range || (!range.from && !range.to)) continue;
      list.push({
        table: dateSlicer.table,
        field: dateSlicer.field,
        operator: 'between',
        value: range.from || undefined,
        valueTo: range.to || undefined
      });
    }

    for (const s of slicers) {
      if (s.type !== 'dropdown') continue;
      const vals = dropdownSelections[s.id];
      if (vals && vals.length > 0) {
        list.push({
          table: s.table,
          field: s.field,
          operator: 'in',
          value: vals
        });
      }
    }

    return list;
  }, [slicers, dateRange, roleDateRanges, dropdownSelections]);

  const runtimeCrossFilters = useMemo<WidgetFilter[]>(() => {
    if (!crossFilter) return [];
    const widget = widgets.find(candidate => candidate.id === crossFilter.sourceWidgetId);
    if (!widget || widget.type === 'kpi' || widget.type === 'table') return [];
    const config = safeParseJson<WidgetQueryConfig | null>(widget.queryConfigJson, null);
    const field = config?.dimensions?.[0];
    if (config?.customSql || !field || (field.timeGrain && field.timeGrain !== 'none') ||
      field.table !== crossFilter.table || field.field !== crossFilter.field) return [];
    return [
      {
        table: crossFilter.table,
        field: crossFilter.field,
        operator: 'equals',
        value: crossFilter.value,
        sourceWidgetId: crossFilter.sourceWidgetId
      }
    ];
  }, [crossFilter, widgets]);

  const batchPayload = useMemo(() => {
    return {
      dashboardId,
      pageId: activePage?.id,
      widgets: widgets.map(w => {
        const override = timeGrainOverrides[w.id];
        const drillPath = drillPaths[w.id];
        const config = override ? safeParseJson<WidgetQueryConfig | null>(w.queryConfigJson, null) : null;
        const grain = config?.dimensions?.[0]?.timeGrain;
        return {
          id: w.id,
          runtime: {
            includeComparison: w.type === 'kpi',
            timeGrain: grain && grain !== 'none' && !config?.customSql && !drillPath?.length ? override : undefined,
            ...(drillPath?.length ? { drillPath } : {})
          }
        };
      }),
      runtime: {
        slicers: runtimeSlicers,
        crossFilters: runtimeCrossFilters
      }
    };
  }, [dashboardId, activePage?.id, widgets, runtimeSlicers, runtimeCrossFilters, timeGrainOverrides, drillPaths]);

  const { data: batchRes, isLoading, isFetching, isPlaceholderData, isError, refetch } = useQuery<{
    results: Record<string, WidgetQueryResult>;
  }>({
    queryKey: [
      'page-widgets-batch',
      dashboardId,
      activePage?.id,
      widgets.map(w => w.id),
      runtimeSlicers,
      runtimeCrossFilters,
      timeGrainOverrides,
      drillPaths
    ],
    queryFn: () =>
      api
        .post<{ results: Record<string, WidgetQueryResult> }>('/widgets/query-batch', batchPayload)
        .then(r => r.data),
    enabled: !!viewerScope && !!activePage && widgets.length > 0 && activeDashboardId === viewerScope,
    placeholderData: keepPreviousData
  });

  const { data: revisions } = useQuery<DashboardRevisionSummary[]>({
    queryKey: ['dashboard-revisions', dashboardId],
    queryFn: () => api.get<DashboardRevisionSummary[]>(`/dashboards/${dashboardId}/revisions`).then(r => r.data),
    enabled: effectiveSuperAdmin
  });

  const invalidateCanvas = () => {
    queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
    queryClient.invalidateQueries({ queryKey: ['page-widgets-batch', dashboardId] });
    queryClient.invalidateQueries({ queryKey: ['widget-table-sort', dashboardId] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-revisions', dashboardId] });
    queryClient.invalidateQueries({ queryKey: ['analytics-workflow', dashboardId] });
  };

  const publishDraftMut = useMutation({
    mutationFn: () => publishDashboardDraft(dashboardId, true),
    onSuccess: (res) => {
      setGenerationError('');
      setLastBackupRevisionId(res.revisionId || null);
      setGenerationNotice(
        `Published ${res.pagesPublished} draft page(s) to live viewers.${res.revisionId ? ' Previous published layout saved to revision history.' : ''}`
      );
      router.replace(pathname, { scroll: false });
      invalidateCanvas();
    },
    onError: (err: unknown) => {
      setGenerationNotice('');
      setGenerationError(getApiErrorMessage(err, 'Could not publish draft dashboard.'));
    }
  });

  const discardDraftMut = useMutation({
    mutationFn: () => discardDashboardDraft(dashboardId),
    onSuccess: (res) => {
      setGenerationError('');
      setGenerationNotice(`Discarded ${res.discardedPages} draft page(s). Live published pages remain unchanged.`);
      router.replace(pathname, { scroll: false });
      invalidateCanvas();
    },
    onError: (err: unknown) => {
      setGenerationNotice('');
      setGenerationError(getApiErrorMessage(err, 'Could not discard draft pages.'));
    }
  });

  const handleSelectPage = (nextPage: DashboardPageModel) => {
    if (nextPage.id === activePage?.id) return;
    let nextCrossFilter = crossFilter;
    if (crossFilter) {
      const existsOnTarget = (nextPage.widgets || []).some(w => w.id === crossFilter.sourceWidgetId);
      if (!existsOnTarget) {
        setFilterNotice(`Chart filter (${crossFilter.label}) was cleared when switching to ${nextPage.name}.`);
        nextCrossFilter = null;
      }
    }
    pushViewerEntry(nextPage, { ...useBiFilterStore.getState(), crossFilter: nextCrossFilter });
  };

  const reorderMutation = useMutation({
    mutationFn: (layouts: Array<{ id: string; layout: WidgetLayoutConfig }>) =>
      api.put(`/pages/${activePage?.id}/reorder-widgets`, { layouts }),
    onSuccess: invalidateCanvas
  });

  const deleteWidgetMutation = useMutation({
    mutationFn: (widgetId: string) => api.delete(`/pages/widgets/${widgetId}`),
    onSuccess: invalidateCanvas
  });

  const createPageMutation = useMutation({
    mutationFn: (name: string) => api.post<{ id: string }>('/pages', { dashboardId, name }),
    onSuccess: (res) => {
      invalidateCanvas();
      router.push(`${pathname}?page=${res.data.id}`, { scroll: false });
    }
  });

  const renamePageMutation = useMutation({
    mutationFn: ({ pageId, name }: { pageId: string; name: string }) =>
      api.put(`/pages/${pageId}`, { name }),
    onSuccess: () => {
      setRenamingPageId(null);
      setRenamePageValue('');
      invalidateCanvas();
    }
  });

  const duplicatePageMutation = useMutation({
    mutationFn: (pageId: string) =>
      api.post<{ id: string }>(`/pages/${pageId}/duplicate`),
    onSuccess: (res) => {
      invalidateCanvas();
      router.push(`${pathname}?page=${res.data.id}`, { scroll: false });
    }
  });

  const reorderPagesMutation = useMutation({
    mutationFn: (pageIds: string[]) =>
      api.put(`/pages/dashboard/${dashboardId}/reorder`, { pageIds }),
    onSuccess: invalidateCanvas
  });

  const inspectSqlQuery = useQuery<{
    customSql: boolean;
    sql: string;
    parameters: unknown[];
    unappliedFilters: string[];
    appliedRules: string[];
  }>({
    queryKey: ['widget-inspect-sql', dashboardId, activePage?.id, inspectedWidget?.id, batchPayload.runtime],
    queryFn: () =>
      api
        .post('/widgets/inspect-sql', {
          dashboardId,
          pageId: activePage!.id,
          widgetId: inspectedWidget!.id,
          runtime: batchPayload.runtime
        })
        .then(r => r.data),
    enabled: Boolean(effectiveSuperAdmin && activePage?.id && inspectedWidget?.id),
    retry: false
  });

  const deletePageMutation = useMutation({
    mutationFn: (pageId: string) => api.delete(`/pages/${pageId}`),
    onSuccess: () => {
      router.replace(pathname, { scroll: false });
      invalidateCanvas();
    }
  });

  const regenerateMutation = useMutation({
    mutationFn: ({ proposalId, reviewedMeasureRevisionId }: { proposalId: string; reviewedMeasureRevisionId?: string }) =>
      api.post<{
        pagesCreated: number;
        widgetsCreated: number;
        pages?: DashboardPageModel[];
        revisionId?: string | null;
      }>(
        `/dashboards/${dashboardId}/auto-generate`,
        reviewedMeasureRevisionId ? { reviewedMeasureRevisionId, proposalId } : { replaceExisting: true, proposalId }
      ),
    onSuccess: (res, { reviewedMeasureRevisionId }) => {
      setGenerationError('');
      if (reviewedMeasureRevisionId) {
        setGenerationNotice('Added the reviewed KPI page.');
        const addedPage = res.data.pages?.[0];
        if (addedPage) {
          queryClient.setQueryData<DashboardPageModel[]>(['dashboard-pages', dashboardId], (cached = pages) =>
            cached.some(page => page.id === addedPage.id) ? cached : [...cached, addedPage]
          );
          router.replace(`${pathname}?page=${encodeURIComponent(addedPage.id)}`, { scroll: false });
        }
        invalidateCanvas();
        return;
      }
      setLastBackupRevisionId(res.data.revisionId || null);
      setGenerationNotice(
        res.data.revisionId
          ? `Regenerated ${res.data.pagesCreated} pages (${res.data.widgetsCreated} widgets). Previous layout was saved.`
          : `Generated ${res.data.pagesCreated} pages (${res.data.widgetsCreated} widgets).`
      );
      if (Array.isArray(res.data.pages)) {
        queryClient.setQueryData(['dashboard-pages', dashboardId], res.data.pages);
      }
      router.replace(pathname, { scroll: false });
      invalidateCanvas();
    },
    onError: (err: unknown) => {
      setGenerationNotice('');
      setGenerationError(
        getApiErrorMessage(err, 'Failed to regenerate dashboard. Your existing pages were preserved.')
      );
    }
  });

  const generationPreview = useMutation({
    mutationFn: (reviewedMeasureRevisionId: string | undefined) => api.post<GenerationProposal>(
      `/dashboards/${dashboardId}/auto-generate`, { previewOnly: true, reviewedMeasureRevisionId }
    ).then(response => response.data),
    onSuccess: (proposal, reviewedMeasureRevisionId) => {
      setGenerationError('');
      const measure = proposal.reviewedMeasure;
      if (measure) {
        setConfirmState({
          isOpen: true,
          title: `Review ${measure.name} · v${measure.revision}`,
          message: `${measure.description} Preview value with the measure’s saved rules and all dates is ${measure.value}. Add this KPI on its own page and keep the existing pages.`,
          variant: 'info',
          confirmLabel: 'Add KPI page',
          onConfirm: () => {
            setConfirmState(previous => ({ ...previous, isOpen: false }));
            regenerateMutation.mutate({ proposalId: proposal.proposalId, reviewedMeasureRevisionId });
          }
        });
        return;
      }
      const pageSummary = proposal.pages
        .map(page => {
          const base = `${page.name} (${page.candidates.length} widgets from ${page.candidates[0]?.table ?? 'the catalog'})`;
          return page.reasons?.length ? `${base} — ${page.reasons.join('; ')}` : base;
        })
        .join('. ');
      const qualitySummary = proposal.qualityNotes?.length
        ? ` Data quality: ${proposal.qualityNotes.join(' · ')}.`
        : '';
      setConfirmState({ isOpen: true, title: 'Review generated pages',
        message: `${pageSummary}.${qualitySummary} Publishing replaces the canvas and saves a recovery revision.`,
        variant: 'danger', confirmLabel: 'Publish pages', onConfirm: () => {
          setConfirmState(previous => ({ ...previous, isOpen: false }));
          regenerateMutation.mutate({ proposalId: proposal.proposalId });
        } });
    },
    onError: error => setGenerationError(getApiErrorMessage(error, 'Could not prepare a dashboard proposal.'))
  });

  const restoreRevisionMutation = useMutation({
    mutationFn: (revisionId: string) =>
      api.post<{
        pagesRestored: number;
        widgetsRestored: number;
        pages?: DashboardPageModel[];
      }>(
        `/dashboards/${dashboardId}/revisions/${revisionId}/restore`
      ),
    onSuccess: (res) => {
      setGenerationError('');
      setLastBackupRevisionId(null);
      setGenerationNotice(
        `Restored previous layout (${res.data.pagesRestored} pages, ${res.data.widgetsRestored} widgets).`
      );
      if (Array.isArray(res.data.pages)) {
        queryClient.setQueryData(['dashboard-pages', dashboardId], res.data.pages);
      }
      router.replace(pathname, { scroll: false });
      invalidateCanvas();
    },
    onError: (err: unknown) => {
      setGenerationError(getApiErrorMessage(err, 'Failed to restore saved dashboard layout.'));
    }
  });

  const handleMoveWidget = (idx: number, direction: -1 | 1) => {
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= widgets.length) return;
    const reordered = [...widgets];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(targetIdx, 0, moved);

    const layouts = reordered.map((w, order) => {
      const l = safeParseJson<WidgetLayoutConfig>(w.layoutJson, { colSpan: 6, height: 'md', order });
      return { id: w.id, layout: { ...l, order } };
    });
    reorderMutation.mutate(layouts);
  };

  const handleChangeSpan = (widget: DashboardWidgetModel, colSpan: number) => {
    const layouts = widgets.map((w, order) => {
      const l = safeParseJson<WidgetLayoutConfig>(w.layoutJson, { colSpan: 6, height: 'md', order });
      return {
        id: w.id,
        layout: w.id === widget.id ? { ...l, colSpan, order } : { ...l, order }
      };
    });
    reorderMutation.mutate(layouts);
  };

  const resultsMap = batchRes?.results || {};
  const privateFilterNotice = urlState.privateFilterKey && activeDashboardId === viewerScope &&
    !crossFilter && !Object.values(dropdownSelections).some(values => values.length) && !Object.values(roleDateRanges).some(range => range.from || range.to)
    ? 'The private filters for this link are unavailable in this tab.'
    : null;
  const missingPageNotice = urlState.pageId && activePage?.id !== urlState.pageId
    ? 'The linked page is unavailable. Showing the first dashboard page.'
    : null;

  const renderWidget = (w: DashboardWidgetModel, idx: number) => {
    const layout = safeParseJson<WidgetLayoutConfig>(w.layoutJson, {
      colSpan: w.type === 'kpi' ? 3 : 6,
      order: idx
    });
    const spanClass = COL_SPAN_CLASSES[layout.colSpan] || COL_SPAN_CLASSES[6];
    const chartHeight = HEIGHT_PX[layout.height || 'md'] || 280;
    const result = isError
      ? { data: [], columns: [], totalCount: 0, error: 'Could not refresh this widget. Try Refresh again.' }
      : isPlaceholderData ? undefined : resultsMap[w.id];
    const widgetLoading = isLoading || isPlaceholderData;

    return (
      <div key={w.id} className={`${spanClass} relative group flex flex-col`}>
        {effectiveEditMode && (
          <div className="mb-1.5 shrink-0 px-2.5 py-1.5 rounded-xl bg-inverse text-on-inverse flex flex-wrap items-center justify-between gap-1.5 text-[11px] shadow-md">
            <div className="flex flex-wrap items-center gap-1 min-w-0">
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => handleMoveWidget(idx, -1)}
                title="Move earlier"
                className="p-1 rounded hover:bg-inverse-hover disabled:opacity-30 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={idx === widgets.length - 1}
                onClick={() => handleMoveWidget(idx, 1)}
                title="Move later"
                className="p-1 rounded hover:bg-inverse-hover disabled:opacity-30 cursor-pointer"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <span className="text-text-muted px-1">|</span>
              {WIDTH_LABELS.map(wl => (
                <button
                  key={wl.span}
                  type="button"
                  onClick={() => handleChangeSpan(w, wl.span)}
                  className={`px-1.5 py-0.5 rounded font-bold cursor-pointer ${
                    layout.colSpan === wl.span ? 'bg-accent text-on-accent' : 'text-inverse-muted hover:bg-inverse-hover'
                  }`}
                >
                  {wl.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setInspectedWidget(w)}
                title="Inspect compiled SQL and applied rules"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-inverse-hover hover:bg-card-bg/20 font-bold cursor-pointer"
              >
                <Code2 className="h-3 w-3" /> SQL
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingWidget(w);
                  setDrawerOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-accent hover:bg-accent-hover font-bold cursor-pointer"
              >
                <Pencil className="h-3 w-3" /> Edit
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    isOpen: true,
                    title: 'Delete Widget',
                    message: `Remove "${w.title}" from this page?`,
                    onConfirm: () => {
                      deleteWidgetMutation.mutate(w.id);
                      setConfirmState(prev => ({ ...prev, isOpen: false }));
                    }
                  })
                }
                className="p-1 rounded hover:bg-danger text-danger-bright hover:text-on-accent cursor-pointer"
                title="Delete widget"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        <div role="status" className="shrink-0">
          {result?.snapshot && <p className="px-3 text-xs text-text-muted">{snapshotLabel(result.snapshot)}</p>}
          {w.type !== 'table' && result?.unappliedFilters?.length ? (
            <p className="mb-1.5 rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-ink">
              Filters not applied to {w.title}: {result.unappliedFilters.join(', ')}
            </p>
          ) : null}
        </div>
        <div className="flex-1 min-h-0">
          {w.type === 'kpi' ? (
            <KpiCardWidget widget={w} result={result} isLoading={widgetLoading} currencySymbol={currencySymbol} />
          ) : w.type === 'table' ? (
            <TableWidget
              key={JSON.stringify([viewerScope, w.queryConfigJson])}
              dashboardId={dashboardId}
              widget={w}
              result={result}
              isLoading={widgetLoading}
              canExport={canExport}
              currencySymbol={currencySymbol}
              runtimeSlicers={runtimeSlicers}
              runtimeCrossFilters={runtimeCrossFilters}
              viewerScope={viewerScope}
            />
          ) : (
            <ChartWidget
              widget={w}
              result={result}
              isLoading={widgetLoading}
              height={chartHeight}
              currencySymbol={currencySymbol}
              dashboardId={dashboardId}
              pageId={activePage?.id}
              canExport={canExport}
              canReadDetail={effectiveCanReadDetail}
              runtimeSlicers={runtimeSlicers}
              runtimeCrossFilters={runtimeCrossFilters}
            />
          )}
        </div>
      </div>
    );
  };

  const activeFilterCount = runtimeSlicers.length + runtimeCrossFilters.length;
  const syncLabel = formatSyncTimestamp(lastSyncedAt);

  return (
    <div className="flex-1 flex flex-col min-h-0 w-full">
      {/* Top Canvas Header */}
      <div className="px-4 sm:px-6 lg:px-10 pt-5 sm:pt-7 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-accent mb-1">
            <BarChart3 className="h-3.5 w-3.5" />
            <span>Analytics Dashboard</span>
            {effectiveSuperAdmin && databaseName && (
              <span className="font-mono text-text-muted normal-case">· {databaseName}</span>
            )}
            {effectiveSuperAdmin && syncLabel && (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-surface-subtle border border-card-border px-2 py-0.5 text-[10px] font-semibold text-text-muted normal-case tracking-normal"
                title={lastSyncedAt ? `Schema synced: ${new Date(lastSyncedAt).toLocaleString()}` : undefined}
              >
                <Clock className="h-3 w-3" />
                Synced {syncLabel}
              </span>
            )}
            {activeFilterCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft border border-accent-line px-2 py-0.5 text-[10px] font-bold text-accent-ink normal-case tracking-normal">
                <Filter className="h-3 w-3" />
                {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'} active
              </span>
            )}
          </div>
          <h1 className="text-2xl lg:text-3xl font-black text-text-main tracking-tight">{dashboardName}</h1>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => {
                setPreviewAsViewer(prev => {
                  const next = !prev;
                  if (next) setEditMode(false);
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold shadow-xs cursor-pointer border transition-all ${
                previewAsViewer
                  ? 'bg-warning-soft text-warning-ink border-warning-line'
                  : 'bg-card-bg hover:bg-surface-subtle text-text-main border-card-border'
              }`}
            >
              {previewAsViewer ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5 text-text-muted" />}
              {previewAsViewer ? 'Exit Viewer Preview' : 'Preview as Viewer'}
            </button>
          )}
          {effectiveSuperAdmin && (
            <button
              type="button"
              onClick={() => setEditMode(prev => !prev)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold shadow-xs cursor-pointer border transition-all ${
                editMode
                  ? 'bg-inverse text-on-inverse border-sidebar-border'
                  : 'bg-accent hover:bg-accent-hover text-on-accent border-accent'
              }`}
            >
              {editMode ? <Eye className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
              {editMode ? 'Done Editing' : 'Edit Dashboard'}
            </button>
          )}
          {!previewAsViewer && headerActions}
          <button
            type="button"
            onClick={() => {
              void refetch();
              void queryClient.invalidateQueries({ queryKey: ['widget-table-sort', dashboardId] });
            }}
            title="Refresh dashboard data"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card-bg hover:bg-surface-subtle border border-card-border text-xs font-bold text-text-main shadow-xs cursor-pointer print:hidden"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-accent ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            title="Print or export visual dashboard as PDF"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card-bg hover:bg-surface-subtle border border-card-border text-xs font-bold text-text-main shadow-xs cursor-pointer print:hidden"
          >
            <Printer className="h-3.5 w-3.5 text-text-muted" />
            Export PDF
          </button>
        </div>
      </div>

      {/* Draft Mode Banner for Super Admins */}
      {effectiveSuperAdmin && draftPages.length > 0 && (
        <div className="mx-4 sm:mx-6 lg:mx-10 mb-4 rounded-2xl border border-warning-line bg-warning-soft/90 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-warning-ink">
            <span className="rounded-md bg-warning px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-on-accent">
              Draft Preview
            </span>
            <span className="font-bold">
              {draftPages.length} unpublished draft page{draftPages.length === 1 ? '' : 's'} (hidden from viewers).
            </span>
            {publishedPages.length > 0 && (
              <span className="text-warning-ink/80">
                {publishedPages.length} published page{publishedPages.length === 1 ? '' : 's'} remain live until you publish.
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={publishDraftMut.isPending}
              onClick={() => publishDraftMut.mutate()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent hover:bg-accent-hover px-3.5 py-1.5 text-xs font-bold text-on-accent shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {publishDraftMut.isPending ? 'Publishing…' : 'Publish Draft to Viewers'}
            </button>
            <button
              type="button"
              disabled={discardDraftMut.isPending}
              onClick={() =>
                setConfirmState({
                  isOpen: true,
                  title: 'Discard Draft Pages',
                  message: `Discard ${draftPages.length} unpublished draft page(s)? Live published pages will not be affected.`,
                  confirmLabel: 'Discard Draft',
                  onConfirm: () => {
                    discardDraftMut.mutate();
                    setConfirmState(prev => ({ ...prev, isOpen: false }));
                  }
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-danger-line bg-card-bg px-3 py-1.5 text-xs font-bold text-danger-ink hover:bg-danger-soft cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {discardDraftMut.isPending ? 'Discarding…' : 'Discard Draft'}
            </button>
            <Link
              href={`/super-admin/dashboards/${dashboardId}/recommendations`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-warning-line bg-card-bg px-3 py-1.5 text-xs font-bold text-warning-ink hover:bg-surface-subtle"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to AI Studio
            </Link>
          </div>
        </div>
      )}

      {/* Top Page Tabs Bar (Above the Fold) */}
      {visiblePages.length > 0 && (
        <div
          ref={pageRailRef}
          tabIndex={0}
          aria-label="Dashboard pages"
          className="mx-4 sm:mx-6 lg:mx-10 mb-5 bg-card-bg border border-card-border rounded-2xl px-3 sm:px-4 py-2 flex items-center gap-2 overflow-x-auto shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <span className="text-[10px] font-extrabold uppercase tracking-widest text-text-muted pr-1.5 shrink-0">
            Pages
          </span>
          {visiblePages.map((p, pageIdx) => {
            const active = activePage?.id === p.id;
            const isRenaming = effectiveEditMode && renamingPageId === p.id;
            const movePage = (delta: -1 | 1) => {
              const target = pageIdx + delta;
              if (target < 0 || target >= visiblePages.length) return;
              const nextOrder = [...visiblePages];
              const [moved] = nextOrder.splice(pageIdx, 1);
              nextOrder.splice(target, 0, moved);
              reorderPagesMutation.mutate(nextOrder.map(item => item.id));
            };
            return (
              <div key={p.id} className="inline-flex items-center shrink-0 gap-0.5">
                {isRenaming ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (renamePageValue.trim()) {
                        renamePageMutation.mutate({ pageId: p.id, name: renamePageValue.trim() });
                      }
                    }}
                    className="inline-flex items-center gap-1"
                  >
                    <input
                      type="text"
                      value={renamePageValue}
                      onChange={(e) => setRenamePageValue(e.target.value)}
                      autoFocus
                      maxLength={80}
                      aria-label="Rename page"
                      className="w-36 rounded-lg border border-accent bg-card-bg px-2 py-1 text-xs font-bold text-text-main focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!renamePageValue.trim() || renamePageMutation.isPending}
                      className="p-1 rounded-lg bg-accent text-on-accent cursor-pointer disabled:opacity-50"
                      title="Save page name"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingPageId(null);
                        setRenamePageValue('');
                      }}
                      className="p-1 rounded-lg text-text-muted hover:text-text-main cursor-pointer"
                      title="Cancel rename"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <button
                    ref={(el) => {
                      pageTabRefs.current[p.id] = el;
                    }}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleSelectPage(p)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer border ${
                      active
                        ? 'bg-accent text-on-accent border-accent shadow-xs'
                        : 'bg-surface-subtle text-text-muted border-card-border hover:text-text-main hover:bg-surface-hover'
                    }`}
                  >
                    {p.name}
                    {p.isPublished === false && (
                      <span className="ml-1.5 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-warning-ink">
                        Draft
                      </span>
                    )}
                  </button>
                )}
                {effectiveEditMode && active && !isRenaming && (
                  <div className="inline-flex items-center gap-0.5 ml-0.5">
                    {visiblePages.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={pageIdx === 0 || reorderPagesMutation.isPending}
                          onClick={() => movePage(-1)}
                          className="p-1 text-text-muted hover:text-text-main hover:bg-surface-subtle rounded-lg cursor-pointer disabled:opacity-30"
                          title="Move page left"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={pageIdx === visiblePages.length - 1 || reorderPagesMutation.isPending}
                          onClick={() => movePage(1)}
                          className="p-1 text-text-muted hover:text-text-main hover:bg-surface-subtle rounded-lg cursor-pointer disabled:opacity-30"
                          title="Move page right"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingPageId(p.id);
                        setRenamePageValue(p.name);
                      }}
                      className="p-1 text-text-muted hover:text-text-main hover:bg-surface-subtle rounded-lg cursor-pointer"
                      title="Rename page"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={duplicatePageMutation.isPending}
                      onClick={() => duplicatePageMutation.mutate(p.id)}
                      className="p-1 text-text-muted hover:text-accent hover:bg-surface-subtle rounded-lg cursor-pointer disabled:opacity-40"
                      title="Duplicate page"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    {visiblePages.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            isOpen: true,
                            title: 'Delete Page',
                            message: `Delete page "${p.name}" and all its widgets?`,
                            onConfirm: () => {
                              deletePageMutation.mutate(p.id);
                              setConfirmState(prev => ({ ...prev, isOpen: false }));
                            }
                          })
                        }
                        className="p-1 text-danger hover:bg-danger-soft rounded-lg cursor-pointer"
                        title="Delete page"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {effectiveEditMode && (
            <button
              type="button"
              onClick={() => createPageMutation.mutate(`Page ${visiblePages.length + 1}`)}
              disabled={createPageMutation.isPending}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-surface-hover hover:bg-surface-hover text-xs font-bold text-text-main cursor-pointer shrink-0"
            >
              <Plus className="h-3.5 w-3.5" /> Add Page
            </button>
          )}
        </div>
      )}

      {/* Super Admin Edit Toolbar */}
      {effectiveEditMode && activePage && (
        <div className="mx-4 sm:mx-6 lg:mx-10 mb-4 px-4 py-3 rounded-2xl bg-accent-soft/80 border border-accent-line flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-bold text-accent-ink">
            Edit Mode Active — Resize cards, reorder, tweak metrics in plain English, or adjust filters.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setEditingWidget(null);
                setDrawerOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-accent hover:bg-accent-hover text-on-accent text-xs font-bold cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Add Widget
            </button>
            <button
              type="button"
              onClick={() => setPageModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-card-bg hover:bg-surface-subtle border border-accent-line text-accent-ink text-xs font-bold cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" /> Page & Filters
            </button>
            <button
              type="button"
              disabled={regenerateMutation.isPending || generationPreview.isPending}
              onClick={() => generationPreview.mutate(undefined)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-card-bg hover:bg-success-soft border border-success-line text-success-ink text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {regenerateMutation.isPending ? 'Publishing…' : generationPreview.isPending ? 'Preparing…' : 'Review generation'}
            </button>
            {reviewedCounts.length > 0 && (
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor={measurePickerId} className="block text-xs font-semibold text-text-main">Reviewed measure</label>
                  <select id={measurePickerId} name="reviewedMeasure" value={selectedReviewedCount?.id ?? ''}
                    onChange={event => setReviewedMeasureRevisionId(event.target.value)}
                    className="mt-1 block max-w-56 rounded-lg border border-card-border bg-card-bg px-2 py-1.5 text-xs">
                    <option value="">Choose a measure</option>
                    {reviewedCounts.map(measure => (
                      <option key={measure.id} value={measure.id}>{measure.name} · v{measure.revision}</option>
                    ))}
                  </select>
                </div>
                <button type="button" disabled={!selectedReviewedCount || generationPreview.isPending || regenerateMutation.isPending}
                  onClick={() => generationPreview.mutate(selectedReviewedCount?.id)}
                  className="rounded-xl border border-success-line bg-card-bg px-3 py-1.5 text-xs font-bold text-success-ink hover:bg-success-soft disabled:opacity-50">
                  Review KPI
                </button>
              </div>
            )}
            {revisions && revisions.length > 0 && (
              <button
                type="button"
                disabled={restoreRevisionMutation.isPending}
                onClick={() =>
                  setConfirmState({
                    isOpen: true,
                    title: 'Restore Previous Layout',
                    message: `Restore saved layout (${revisions[0].pageCount} pages, ${revisions[0].widgetCount} widgets) from ${new Date(revisions[0].createdAt).toLocaleString()}?`,
                    variant: 'info',
                    confirmLabel: 'Restore Layout',
                    onConfirm: () => {
                      restoreRevisionMutation.mutate(revisions[0].id);
                      setConfirmState(prev => ({ ...prev, isOpen: false }));
                    }
                  })
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-card-bg hover:bg-warning-soft border border-warning-line text-warning-ink text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {restoreRevisionMutation.isPending ? 'Restoring...' : 'Restore Previous'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Regeneration / Recovery Banners */}
      {(generationNotice || generationError) && (
        <div className="mx-4 sm:mx-6 lg:mx-10 mb-4 space-y-2">
          {generationNotice && (
            <div role="status" className="bg-success-soft border border-success-line text-success-ink rounded-2xl px-4 py-3 text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Check className="h-4 w-4 text-success shrink-0" />
                <span>{generationNotice}</span>
              </div>
              <div className="flex items-center gap-2">
                {lastBackupRevisionId && effectiveSuperAdmin && (
                  <button
                    type="button"
                    disabled={restoreRevisionMutation.isPending}
                    onClick={() => restoreRevisionMutation.mutate(lastBackupRevisionId)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-card-bg border border-success-line font-bold text-success-ink hover:bg-success-subtle cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {restoreRevisionMutation.isPending ? 'Restoring...' : 'Restore Previous Layout'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setGenerationNotice('')}
                  aria-label="Dismiss notice"
                  className="p-1 text-success-ink hover:text-success-ink cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {generationError && (
            <div role="alert" className="bg-danger-soft border border-danger-line text-danger-ink rounded-2xl px-4 py-3 text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 text-danger shrink-0" />
                <span>{generationError}</span>
              </div>
              <div className="flex items-center gap-2">
                {effectiveSuperAdmin && (
                  <button
                    type="button"
                    disabled={regenerateMutation.isPending || generationPreview.isPending}
                    onClick={() => generationPreview.mutate(undefined)}
                    className="px-3 py-1 rounded-lg bg-card-bg border border-danger-line font-bold text-danger-ink hover:bg-danger-subtle cursor-pointer disabled:opacity-50"
                  >
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setGenerationError('')}
                  aria-label="Dismiss error"
                  className="p-1 text-danger-ink hover:text-danger-ink cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Page Workspace */}
      <div className="px-4 sm:px-6 lg:px-10 pb-8 flex-1 space-y-4 sm:space-y-5">
        {previewAsViewer && visiblePages.length === 0 ? (
          <div className="bg-card-bg border border-warning-line rounded-3xl p-12 text-center space-y-3">
            <EyeOff className="h-8 w-8 text-warning-ink mx-auto" />
            <p className="text-sm font-bold text-text-main">
              Viewer Preview: 0 published pages visible to viewers
            </p>
            <p className="text-xs text-text-muted max-w-md mx-auto">
              All {draftPages.length} existing page{draftPages.length === 1 ? ' is a draft' : 's are drafts'}. Exit Viewer Preview and click &ldquo;Publish Draft to Viewers&rdquo; to make them live.
            </p>
          </div>
        ) : (
          <>
            {effectiveSuperAdmin && <AiPromptBar
              dashboardId={dashboardId}
              activePageId={activePage?.id}
              widgetCount={widgets.length}
              currencySymbol={currencySymbol}
              canExport={canExport}
              isSuperAdmin={effectiveSuperAdmin}
              runtimeSlicers={runtimeSlicers}
              runtimeCrossFilters={runtimeCrossFilters}
              onPinned={invalidateCanvas}
            />}

            {activePage && <SlicerBar
              key={activePage.id}
              dashboardId={dashboardId}
              pageId={activePage.id}
              slicers={slicers}
              hasPageCrossFilter={runtimeCrossFilters.length > 0}
              isSuperAdmin={effectiveSuperAdmin}
              filterNotice={missingPageNotice || filterNotice || privateFilterNotice}
              onDismissNotice={!missingPageNotice && filterNotice ? () => setFilterNotice(null) : undefined}
              onResetNotice={(msg) => setFilterNotice(msg)}
            />}

            {widgets.length > 0 ? (
              <div className="grid grid-cols-12 gap-5">
                {widgets.map((w, idx) => renderWidget(w, idx))}
              </div>
            ) : (
              <div className="bg-card-bg border border-dashed border-card-border rounded-3xl p-14 text-center space-y-3">
                <Layers className="h-8 w-8 text-accent mx-auto" />
                <p className="text-sm font-bold text-text-main">This page has no widgets yet</p>
                {effectiveSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditMode(true);
                      setEditingWidget(null);
                      setDrawerOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-accent text-on-accent text-xs font-bold cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add First Widget
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {activePage && (
        <WidgetEditorDrawer
          key={`${activePage.id}-${editingWidget?.id || 'new'}-${drawerOpen}`}
          isOpen={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          dashboardId={dashboardId}
          pageId={activePage.id}
          models={models}
          relations={relations}
          currencySymbol={currencySymbol}
          editingWidget={editingWidget}
          filterContext={batchPayload.runtime}
          defaultOrder={widgets.length}
          onSaved={invalidateCanvas}
        />
      )}

      {activePage && (
        <PageSlicerModal
          key={`${activePage.id}-${pageModalOpen}`}
          isOpen={pageModalOpen}
          onClose={() => setPageModalOpen(false)}
          page={activePage}
          models={models}
          onSaved={invalidateCanvas}
        />
      )}

      <ConfirmationModal
        isOpen={confirmState.isOpen}
        title={confirmState.title}
        message={confirmState.message}
        variant={confirmState.variant || 'danger'}
        confirmLabel={confirmState.confirmLabel || 'Confirm'}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState(prev => ({ ...prev, isOpen: false }))}
      />

      {inspectedWidget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim/60 backdrop-blur-xs">
          <div className="bg-card-bg border border-card-border rounded-2xl w-full max-w-2xl shadow-2xl p-6 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between gap-3 border-b border-card-border pb-3">
              <div>
                <h3 className="text-base font-bold text-text-main flex items-center gap-2">
                  <Code2 className="h-4 w-4 text-accent" />
                  SQL &amp; Ruleset Trace: {inspectedWidget.title}
                </h3>
                <p className="text-xs text-text-muted mt-0.5">
                  Compiled MySQL query and active DataSource ruleset guards applied for current filters.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedWidget(null)}
                aria-label="Close SQL trace"
                className="p-1.5 rounded-lg text-text-muted hover:text-text-main hover:bg-surface-subtle cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
              {inspectSqlQuery.isPending ? (
                <div className="py-10 text-center text-text-muted font-medium">Compiling SQL trace...</div>
              ) : inspectSqlQuery.isError ? (
                <div className="rounded-xl border border-danger-line bg-danger-soft p-3.5 text-danger-ink font-medium">
                  {getApiErrorMessage(inspectSqlQuery.error, 'Could not inspect SQL for this widget.')}
                </div>
              ) : inspectSqlQuery.data ? (
                <>
                  {inspectSqlQuery.data.appliedRules.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
                        Active Ruleset Guards on Touched Tables
                      </div>
                      <ul className="flex flex-wrap gap-1.5">
                        {inspectSqlQuery.data.appliedRules.map((rule, i) => (
                          <li
                            key={i}
                            className="rounded-lg border border-accent-line bg-accent-soft px-2.5 py-1 text-[11px] font-semibold text-accent-ink"
                          >
                            {rule}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {inspectSqlQuery.data.unappliedFilters.length > 0 && (
                    <div className="rounded-xl border border-warning-line bg-warning-soft px-3.5 py-2 text-warning-ink font-semibold">
                      Unapplied page filters: {inspectSqlQuery.data.unappliedFilters.join(', ')}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
                        {inspectSqlQuery.data.customSql ? 'Custom SQL Statement' : 'Compiled MySQL Query'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {isSuperAdmin && (
                          <Link
                            href={`/super-admin/dashboards/${dashboardId}/reports?draft=new&mode=sql`}
                            onClick={() => {
                              if (inspectSqlQuery.data) {
                                writeWidgetSqlStudioHandoff(dashboardId, {
                                  title: inspectedWidget.title,
                                  sql: inspectSqlQuery.data.sql,
                                  parameters: inspectSqlQuery.data.parameters
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-accent-line bg-accent-soft px-2.5 py-1 text-[11px] font-bold text-accent-ink hover:bg-accent-subtle"
                          >
                            Open in Custom SQL Studio <ExternalLink className="h-3 w-3" />
                          </Link>
                        )}
                        <button
                          type="button"
                          onClick={() => void navigator.clipboard?.writeText(inspectSqlQuery.data?.sql || '')}
                          className="inline-flex items-center gap-1 rounded-lg border border-card-border bg-surface-subtle px-2 py-1 text-[11px] font-bold text-text-main hover:bg-surface-hover cursor-pointer"
                        >
                          <Copy className="h-3 w-3" />
                          Copy SQL
                        </button>
                      </div>
                    </div>
                    <pre className="rounded-xl border border-card-border bg-surface-subtle p-3.5 font-mono text-[11px] text-text-main overflow-x-auto whitespace-pre-wrap">
                      {inspectSqlQuery.data.sql}
                    </pre>
                  </div>

                  {inspectSqlQuery.data.parameters.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
                        Bound Parameters
                      </div>
                      <pre className="rounded-xl border border-card-border bg-surface-subtle p-3 font-mono text-[11px] text-text-muted overflow-x-auto">
                        {JSON.stringify(inspectSqlQuery.data.parameters, null, 2)}
                      </pre>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
