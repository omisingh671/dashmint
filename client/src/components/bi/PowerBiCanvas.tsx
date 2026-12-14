'use client';

import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import {
  RefreshCw,
  BarChart3,
  Layers,
  Pencil,
  Eye,
  Plus,
  Trash2,
  ArrowLeft,
  ArrowRight,
  SlidersHorizontal,
  Sparkles,
  RotateCcw,
  AlertCircle,
  Check,
  X
} from 'lucide-react';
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
import { loadMeasureRevisions, measureListKey } from '@/lib/semanticMeasures';

const COL_SPAN_CLASSES: Record<number, string> = {
  3: 'col-span-12 sm:col-span-6 xl:col-span-3',
  4: 'col-span-12 md:col-span-6 xl:col-span-4',
  6: 'col-span-12 lg:col-span-6',
  8: 'col-span-12 xl:col-span-8',
  12: 'col-span-12'
};

const WIDTH_LABELS: Array<{ span: number; label: string }> = [
  { span: 3, label: '1/4' },
  { span: 4, label: '1/3' },
  { span: 6, label: '1/2' },
  { span: 8, label: '2/3' },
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
  currencySymbol?: string;
  pages: DashboardPageModel[];
  models: SchemaModelMeta[];
  relations: TableRelationMeta[];
  canExport: boolean;
  canReadDetail?: boolean;
  isSuperAdmin: boolean;
  headerActions?: React.ReactNode;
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
  const measurePickerId = useId();
  const [reviewedMeasureRevisionId, setReviewedMeasureRevisionId] = useState('');
  const { data: measureRevisions } = useQuery({
    queryKey: measureListKey(dashboardId),
    queryFn: ({ signal }) => loadMeasureRevisions(dashboardId, signal),
    enabled: editMode && isSuperAdmin
  });
  const reviewedCounts = measureRevisions?.filter(item => item.definition.function === 'COUNT_DISTINCT') ?? [];
  const selectedReviewedCount = reviewedCounts.find(item => item.id === reviewedMeasureRevisionId);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<DashboardWidgetModel | null>(null);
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

  const activePage = useMemo(() => {
    if (pages.length === 0) return null;
    return pages.find(p => p.id === urlState.pageId) || pages[0];
  }, [pages, urlState.pageId]);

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
      const currentPage = pages.find(page => page.id === currentPageId) ?? pages[0];
      if (currentPage) pushViewerEntry(currentPage, state);
    });
  }, [viewerScope, urlState, searchParams, defaultDatePreset, hydrateForDashboard, pathname, pages, pushViewerEntry]);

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
    enabled: isSuperAdmin
  });

  const invalidateCanvas = () => {
    queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
    queryClient.invalidateQueries({ queryKey: ['page-widgets-batch', dashboardId] });
    queryClient.invalidateQueries({ queryKey: ['widget-table-sort', dashboardId] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-revisions', dashboardId] });
  };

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
      <div key={w.id} className={`${spanClass} relative group`}>
        {editMode && isSuperAdmin && (
          <div className="mb-1.5 px-2.5 py-1.5 rounded-xl bg-inverse text-on-inverse flex flex-wrap items-center justify-between gap-1.5 text-[11px] shadow-md">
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

        <div role="status">
          {result?.snapshot && <p className="px-3 text-xs text-text-muted">{snapshotLabel(result.snapshot)}</p>}
          {w.type !== 'table' && result?.unappliedFilters?.length ? (
            <p className="mb-1.5 rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-ink">
              Filters not applied to {w.title}: {result.unappliedFilters.join(', ')}
            </p>
          ) : null}
        </div>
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
            canReadDetail={canReadDetail}
            runtimeSlicers={runtimeSlicers}
            runtimeCrossFilters={runtimeCrossFilters}
          />
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 w-full">
      {/* Top Canvas Header */}
      <div className="px-4 sm:px-6 lg:px-10 pt-5 sm:pt-7 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-accent mb-1">
            <BarChart3 className="h-3.5 w-3.5" />
            <span>Interactive BI Dashboard</span>
            {databaseName && (
              <span className="font-mono text-text-muted normal-case">· {databaseName}</span>
            )}
          </div>
          <h1 className="text-2xl lg:text-3xl font-black text-text-main tracking-tight">{dashboardName}</h1>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {isSuperAdmin && (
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
          {headerActions}
          <button
            type="button"
            onClick={() => {
              void refetch();
              void queryClient.invalidateQueries({ queryKey: ['widget-table-sort', dashboardId] });
            }}
            title="Refresh dashboard data"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card-bg hover:bg-surface-subtle border border-card-border text-xs font-bold text-text-main shadow-xs cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-accent ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Top Page Tabs Bar (Above the Fold) */}
      {pages.length > 0 && (
        <div
          ref={pageRailRef}
          tabIndex={0}
          aria-label="Dashboard pages"
          className="mx-4 sm:mx-6 lg:mx-10 mb-5 bg-card-bg border border-card-border rounded-2xl px-3 sm:px-4 py-2 flex items-center gap-2 overflow-x-auto shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <span className="text-[10px] font-extrabold uppercase tracking-widest text-text-muted pr-1.5 shrink-0">
            Pages
          </span>
          {pages.map((p) => {
            const active = activePage?.id === p.id;
            return (
              <div key={p.id} className="inline-flex items-center shrink-0">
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
                {editMode && isSuperAdmin && pages.length > 1 && active && (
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
                    className="ml-1 p-1 text-danger hover:bg-danger-soft rounded-lg cursor-pointer"
                    title="Delete page"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}

          {editMode && isSuperAdmin && (
            <button
              type="button"
              onClick={() => createPageMutation.mutate(`Page ${pages.length + 1}`)}
              disabled={createPageMutation.isPending}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-surface-hover hover:bg-surface-hover text-xs font-bold text-text-main cursor-pointer shrink-0"
            >
              <Plus className="h-3.5 w-3.5" /> Add Page
            </button>
          )}
        </div>
      )}

      {/* Super Admin Edit Toolbar */}
      {editMode && isSuperAdmin && activePage && (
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
                {lastBackupRevisionId && isSuperAdmin && (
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
                {isSuperAdmin && (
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
        {isSuperAdmin && <AiPromptBar
          dashboardId={dashboardId}
          activePageId={activePage?.id}
          widgetCount={widgets.length}
          currencySymbol={currencySymbol}
          canExport={canExport}
          isSuperAdmin={isSuperAdmin}
          runtimeSlicers={runtimeSlicers}
          runtimeCrossFilters={runtimeCrossFilters}
          onPinned={invalidateCanvas}
        />}

        {activePage && <SlicerBar
          dashboardId={dashboardId}
          pageId={activePage.id}
          slicers={slicers}
          hasPageCrossFilter={runtimeCrossFilters.length > 0}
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
            {isSuperAdmin && (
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
    </div>
  );
}
