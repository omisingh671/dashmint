'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import {
  Bookmark,
  Calendar,
  Check,
  ChevronDown,
  Filter,
  Link2,
  RotateCcw,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { DatePreset, SlicerConfig } from '@/lib/biTypes';
import { DateRangeState, useBiFilterStore } from '@/store/biFilterStore';

interface DropdownSlicerProps {
  dashboardId: string;
  pageId: string;
  slicer: SlicerConfig;
}

function DropdownSlicer({ dashboardId, pageId, slicer }: DropdownSlicerProps) {
  const dropdownSelections = useBiFilterStore((s) => s.dropdownSelections);
  const setDropdownValues = useBiFilterStore((s) => s.setDropdownValues);
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  const selected = dropdownSelections[slicer.id] || [];

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const trimmedSearch = searchText.trim();
  const { data, isLoading, isError } = useQuery<{ values: string[] }>({
    queryKey: ['slicer-options', dashboardId, pageId, slicer.id, slicer.table, slicer.field, trimmedSearch],
    queryFn: () =>
      api
        .post<{ values: string[] }>('/widgets/slicer-options', {
          dashboardId,
          pageId,
          slicerId: slicer.id,
          search: trimmedSearch || undefined,
          limit: 150
        })
        .then(res => res.data),
    staleTime: 60_000
  });

  const fetchedOptions = data?.values || [];
  const optionSet = new Set([...selected, ...fetchedOptions]);
  const options = [...optionSet];

  const toggleValue = (val: string) => {
    if (selected.includes(val)) {
      setDropdownValues(
        slicer.id,
        selected.filter(v => v !== val)
      );
    } else {
      setDropdownValues(slicer.id, [...selected, val]);
    }
  };

  const summaryLabel =
    selected.length === 0
      ? 'All'
      : selected.length === 1
        ? selected[0]
        : `${selected.length} selected`;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
        className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
          selected.length > 0
            ? 'bg-accent-soft border-accent-line text-accent-ink'
            : 'bg-surface-subtle border-card-border text-text-main hover:bg-surface-hover'
        }`}
      >
        <span className="text-[11px] font-bold opacity-80 whitespace-nowrap">{slicer.label}:</span>
        <span className="max-w-36 truncate font-bold">{summaryLabel}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={`${slicer.label} options`}
          className="absolute left-0 top-full mt-1.5 z-40 w-64 rounded-2xl border border-card-border bg-card-bg p-2.5 shadow-xl space-y-2"
        >
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={`Search ${slicer.label.toLowerCase()}...`}
              autoFocus
              className="w-full rounded-lg border border-card-border bg-surface-subtle pl-8 pr-2.5 py-1.5 text-xs text-text-main focus:outline-none focus:border-accent"
            />
          </div>

          <div className="flex items-center justify-between text-[11px] px-1">
            <span className="text-text-muted font-medium">
              {selected.length > 0 ? `${selected.length} selected` : 'Showing up to 150'}
            </span>
            {selected.length > 0 && (
              <button
                type="button"
                onClick={() => setDropdownValues(slicer.id, [])}
                className="font-bold text-accent hover:underline cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>

          <div className="max-h-56 overflow-y-auto space-y-0.5 pr-0.5">
            {isLoading ? (
              <p className="px-2 py-3 text-center text-xs text-text-muted">Loading options...</p>
            ) : isError ? (
              <p className="px-2 py-3 text-center text-xs text-danger-ink">Options unavailable</p>
            ) : options.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-text-muted">No matching values</p>
            ) : (
              options.map((opt) => {
                const checked = selected.includes(opt);
                return (
                  <label
                    key={opt}
                    className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs cursor-pointer transition-colors ${
                      checked ? 'bg-accent-soft text-accent-ink font-bold' : 'text-text-main hover:bg-surface-subtle'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleValue(opt)}
                      className="h-3.5 w-3.5 rounded border-card-border text-accent"
                    />
                    <span className="truncate">{opt}</span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface FilterBookmark {
  id: string;
  name: string;
  isShared?: boolean;
  serverSynced?: boolean;
  dateRange: DateRangeState;
  roleDateRanges: Record<string, { from: string; to: string }>;
  dropdownSelections: Record<string, string[]>;
}

interface ServerSavedViewRow {
  id: string;
  name: string;
  isShared: boolean;
  stateJson: {
    dateRange: DateRangeState;
    roleDateRanges: Record<string, { from: string; to: string }>;
    dropdownSelections: Record<string, string[]>;
  };
}

function readSavedBookmarks(storageKey: string): FilterBookmark[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as FilterBookmark[]) : [];
  } catch {
    return [];
  }
}

function writeSavedBookmarks(storageKey: string, bookmarks: FilterBookmark[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(bookmarks));
  } catch {
    // Ignore quota errors
  }
}

interface SlicerBarProps {
  dashboardId: string;
  pageId: string;
  slicers: SlicerConfig[];
  hasPageCrossFilter: boolean;
  isSuperAdmin?: boolean;
  filterNotice?: string | null;
  onDismissNotice?: () => void;
  onResetNotice?: (message: string) => void;
}

const DATE_PRESETS: Array<{ value: DatePreset; label: string }> = [
  { value: 'all', label: 'All Time' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
  { value: '90d', label: '90D' },
  { value: 'ytd', label: 'YTD' },
  { value: 'fy', label: 'FY' },
  { value: 'custom', label: 'Custom' }
];

export default function SlicerBar({
  dashboardId,
  pageId,
  slicers,
  hasPageCrossFilter,
  isSuperAdmin = false,
  filterNotice,
  onDismissNotice,
  onResetNotice
}: SlicerBarProps) {
  const activeDashboardId = useBiFilterStore((s) => s.activeDashboardId);
  const hydrateForDashboard = useBiFilterStore((s) => s.hydrateForDashboard);
  const dateRange = useBiFilterStore((s) => s.dateRange);
  const roleDateRanges = useBiFilterStore((s) => s.roleDateRanges);
  const setRoleDateRange = useBiFilterStore((s) => s.setRoleDateRange);
  const setDatePreset = useBiFilterStore((s) => s.setDatePreset);
  const setCustomDateRange = useBiFilterStore((s) => s.setCustomDateRange);
  const dropdownSelections = useBiFilterStore((s) => s.dropdownSelections);
  const crossFilter = useBiFilterStore((s) => (hasPageCrossFilter ? s.crossFilter : null));
  const clearCrossFilter = useBiFilterStore((s) => s.clearCrossFilter);
  const resetAllFilters = useBiFilterStore((s) => s.resetAllFilters);

  const queryClient = useQueryClient();
  const storageKey = `dashmint:bookmarks:${dashboardId}:${pageId}`;
  const [localBookmarks, setLocalBookmarks] = useState<FilterBookmark[]>(() => readSavedBookmarks(storageKey));
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [bookmarkName, setBookmarkName] = useState('');
  const [shareWithTeam, setShareWithTeam] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const bookmarkRef = useRef<HTMLDivElement | null>(null);

  const serverViewsQuery = useQuery<ServerSavedViewRow[]>({
    queryKey: ['saved-views', dashboardId, pageId],
    queryFn: () => api.get<ServerSavedViewRow[]>(`/pages/views/${dashboardId}/${pageId}`).then(res => res.data),
    staleTime: 60_000,
    retry: false
  });

  const serverBookmarks: FilterBookmark[] = (serverViewsQuery.data ?? []).map(row => ({
    id: row.id,
    name: row.name,
    isShared: row.isShared,
    serverSynced: true,
    dateRange: row.stateJson?.dateRange ?? { preset: 'all' },
    roleDateRanges: row.stateJson?.roleDateRanges ?? {},
    dropdownSelections: row.stateJson?.dropdownSelections ?? {}
  }));
  const serverNames = new Set(serverBookmarks.map(b => b.name.toLowerCase()));
  const bookmarks: FilterBookmark[] = [
    ...serverBookmarks,
    ...localBookmarks.filter(b => !serverNames.has(b.name.toLowerCase()))
  ];

  const saveViewMutation = useMutation({
    mutationFn: (payload: { name: string; isShared: boolean }) =>
      api.post<ServerSavedViewRow>('/pages/views', {
        dashboardId,
        pageId,
        name: payload.name,
        isShared: payload.isShared,
        state: {
          dateRange,
          roleDateRanges,
          dropdownSelections
        }
      }).then(res => res.data),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['saved-views', dashboardId, pageId] });
      const filteredLocal = localBookmarks.filter(b => b.name.toLowerCase() !== saved.name.toLowerCase());
      if (filteredLocal.length !== localBookmarks.length) {
        setLocalBookmarks(filteredLocal);
        writeSavedBookmarks(storageKey, filteredLocal);
      }
      setBookmarkName('');
      setShareWithTeam(false);
      onResetNotice?.(`Saved view "${saved.name}"${saved.isShared ? ' (shared with team)' : ''}.`);
    }
  });

  const deleteViewMutation = useMutation({
    mutationFn: (viewId: string) => api.delete(`/pages/views/${viewId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['saved-views', dashboardId, pageId] });
    }
  });

  useEffect(() => {
    if (!bookmarksOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (bookmarkRef.current && !bookmarkRef.current.contains(e.target as Node)) {
        setBookmarksOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [bookmarksOpen]);

  const handleCopyFilteredLink = async () => {
    try {
      await navigator.clipboard?.writeText(window.location.href);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      onResetNotice?.('Copy the address bar URL to share this filtered view.');
    }
  };

  const [dateSlicer, ...extraDates] = slicers.filter(s => s.type === 'dateRange');
  const dropdownSlicers = slicers.filter(s => s.type === 'dropdown');
  const defaultDatePreset = dateSlicer?.defaultPreset || 'all';

  const hasActiveFilters =
    (Boolean(dateSlicer) && dateRange.preset !== defaultDatePreset) ||
    extraDates.some(slicer => roleDateRanges[slicer.id]?.from || roleDateRanges[slicer.id]?.to) ||
    dropdownSlicers.some(slicer => (dropdownSelections[slicer.id]?.length ?? 0) > 0) ||
    crossFilter !== null;

  const handleSaveBookmark = (e: React.FormEvent) => {
    e.preventDefault();
    const label = bookmarkName.trim();
    if (!label) return;
    saveViewMutation.mutate(
      { name: label, isShared: isSuperAdmin && shareWithTeam },
      {
        onError: () => {
          const next: FilterBookmark[] = [
            ...localBookmarks.filter(b => b.name.toLowerCase() !== label.toLowerCase()),
            {
              id: `${Date.now()}`,
              name: label,
              dateRange,
              roleDateRanges,
              dropdownSelections
            }
          ];
          setLocalBookmarks(next);
          writeSavedBookmarks(storageKey, next);
          setBookmarkName('');
        }
      }
    );
  };

  const handleApplyBookmark = (bm: FilterBookmark) => {
    if (activeDashboardId) {
      hydrateForDashboard(
        activeDashboardId,
        {
          dateRange: bm.dateRange,
          roleDateRanges: bm.roleDateRanges,
          dropdownSelections: bm.dropdownSelections,
          crossFilter: null
        },
        defaultDatePreset
      );
    }
    setBookmarksOpen(false);
    onResetNotice?.(`Applied saved view "${bm.name}".`);
  };

  const handleDeleteBookmark = (bm: FilterBookmark) => {
    if (bm.serverSynced) {
      deleteViewMutation.mutate(bm.id);
      return;
    }
    const next = localBookmarks.filter(b => b.id !== bm.id);
    setLocalBookmarks(next);
    writeSavedBookmarks(storageKey, next);
  };

  const activeContextItems: string[] = [];
  if (dateSlicer && dateRange.preset !== defaultDatePreset) {
    if (dateRange.preset === 'custom') {
      activeContextItems.push(`${dateSlicer.label}: ${dateRange.from || '…'} to ${dateRange.to || '…'}`);
    } else {
      const presetLabel = DATE_PRESETS.find(p => p.value === dateRange.preset)?.label || dateRange.preset;
      activeContextItems.push(`${dateSlicer.label}: ${presetLabel}`);
    }
  }
  for (const s of dropdownSlicers) {
    const vals = dropdownSelections[s.id];
    if (vals && vals.length > 0) {
      activeContextItems.push(`${s.label}: ${vals.join(', ')}`);
    }
  }
  if (crossFilter) {
    activeContextItems.push(`Chart: ${crossFilter.label}`);
  }
  for (const slicer of extraDates) {
    const range = roleDateRanges[slicer.id];
    if (range?.from || range?.to) activeContextItems.push(`${slicer.label}: ${range.from || '…'} to ${range.to || '…'}`);
  }
  const defaultPresetLabel = DATE_PRESETS.find(p => p.value === defaultDatePreset)?.label || 'All Time';

  if (slicers.length === 0 && !crossFilter && !filterNotice) return null;

  return (
    <div className="bg-card-bg border border-card-border rounded-2xl px-4 py-3 shadow-xs space-y-2.5">
      {(slicers.length > 0 || crossFilter) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-text-muted pr-1">
              <Filter className="h-3.5 w-3.5 text-accent" />
              <span>Filters</span>
            </div>

            {dateSlicer && (
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="flex items-center gap-1 bg-surface-subtle border border-card-border rounded-xl p-1">
                  <Calendar className="h-3.5 w-3.5 text-text-muted ml-1.5 mr-0.5" />
                  <span className="text-[11px] font-bold text-text-muted mr-1">{dateSlicer.label}:</span>
                  {DATE_PRESETS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      aria-pressed={dateRange.preset === p.value}
                      onClick={() => setDatePreset(p.value)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                        dateRange.preset === p.value
                          ? 'bg-accent text-on-accent shadow-xs'
                          : 'text-text-muted hover:text-text-main hover:bg-surface-hover'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {dateRange.preset === 'custom' && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <input
                      type="date"
                      aria-label={`${dateSlicer.label} start date`}
                      value={dateRange.from}
                      onChange={(e) => setCustomDateRange(e.target.value, dateRange.to)}
                      className="border border-card-border rounded-lg px-2 py-1 text-xs bg-card-bg"
                    />
                    <span className="text-text-muted">to</span>
                    <input
                      type="date"
                      aria-label={`${dateSlicer.label} end date`}
                      value={dateRange.to}
                      onChange={(e) => setCustomDateRange(dateRange.from, e.target.value)}
                      className="border border-card-border rounded-lg px-2 py-1 text-xs bg-card-bg"
                    />
                  </div>
                )}
              </div>
            )}

            {extraDates.map(slicer => {
              const { from = '', to = '' } = roleDateRanges[slicer.id] ?? {};
              return (
                <fieldset key={slicer.id} className="flex flex-wrap gap-2 rounded-lg border border-card-border px-2 pb-1 text-xs">
                  <legend className="px-1 font-semibold text-text-muted">{slicer.label}</legend>
                  <label>From <input type="date" className="rounded border border-card-border bg-card-bg" value={from}
                    max={to || undefined} onChange={event => setRoleDateRange(slicer.id, event.target.value, to)} /></label>
                  <label>To <input type="date" className="rounded border border-card-border bg-card-bg" value={to}
                    min={from || undefined} onChange={event => setRoleDateRange(slicer.id, from, event.target.value)} /></label>
                </fieldset>
              );
            })}

            {dropdownSlicers.map((s) => (
              <DropdownSlicer key={s.id} dashboardId={dashboardId} pageId={pageId} slicer={s} />
            ))}

            {crossFilter && (
              <button
                type="button"
                onClick={clearCrossFilter}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-accent-soft border border-accent-line text-accent-ink text-xs font-bold hover:bg-accent-subtle cursor-pointer"
              >
                <span>{crossFilter.label}</span>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div ref={bookmarkRef} className="relative">
              <button
                type="button"
                onClick={() => setBookmarksOpen(prev => !prev)}
                className="inline-flex items-center gap-1 text-xs font-bold text-text-muted hover:text-text-main px-2.5 py-1.5 rounded-lg hover:bg-surface-hover cursor-pointer"
                title="Saved filter views"
              >
                <Bookmark className="h-3.5 w-3.5 text-accent" />
                Views{bookmarks.length > 0 ? ` (${bookmarks.length})` : ''}
              </button>

              {bookmarksOpen && (
                <div className="absolute right-0 top-full mt-1.5 z-40 w-72 rounded-2xl border border-card-border bg-card-bg p-3 shadow-xl space-y-3">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    Saved Filter Views
                  </div>
                  {bookmarks.length === 0 ? (
                    <p className="text-xs text-text-muted">No saved views on this page yet.</p>
                  ) : (
                    <ul className="space-y-1 max-h-44 overflow-y-auto">
                      {bookmarks.map(bm => (
                        <li key={bm.id} className="flex items-center justify-between gap-2 rounded-lg bg-surface-subtle px-2.5 py-1.5 text-xs">
                          <button
                            type="button"
                            onClick={() => handleApplyBookmark(bm)}
                            className="flex-1 text-left font-bold text-text-main hover:text-accent truncate cursor-pointer flex items-center gap-1.5"
                          >
                            <span className="truncate">{bm.name}</span>
                            {bm.isShared && (
                              <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[9px] font-bold uppercase text-accent-ink shrink-0">
                                Shared
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBookmark(bm)}
                            aria-label={`Delete view ${bm.name}`}
                            className="p-1 text-text-muted hover:text-danger cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <form onSubmit={handleSaveBookmark} className="space-y-2 border-t border-card-border pt-2.5">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={bookmarkName}
                        onChange={(e) => setBookmarkName(e.target.value)}
                        placeholder="Name current filters..."
                        maxLength={40}
                        className="flex-1 rounded-lg border border-card-border bg-surface-subtle px-2.5 py-1.5 text-xs text-text-main"
                      />
                      <button
                        type="submit"
                        disabled={!bookmarkName.trim() || saveViewMutation.isPending}
                        className="rounded-lg bg-accent px-2.5 py-1.5 text-xs font-bold text-on-accent disabled:opacity-50 cursor-pointer"
                      >
                        {saveViewMutation.isPending ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                    {isSuperAdmin && (
                      <label className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted cursor-pointer">
                        <input
                          type="checkbox"
                          checked={shareWithTeam}
                          onChange={(e) => setShareWithTeam(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-card-border text-accent"
                        />
                        Share with all dashboard viewers
                      </label>
                    )}
                  </form>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleCopyFilteredLink()}
              title="Copy link with current page & filters"
              className="inline-flex items-center gap-1 text-xs font-bold text-text-muted hover:text-text-main px-2.5 py-1.5 rounded-lg hover:bg-surface-hover cursor-pointer"
            >
              {copiedLink ? <Check className="h-3.5 w-3.5 text-success" /> : <Link2 className="h-3.5 w-3.5" />}
              {copiedLink ? 'Copied!' : 'Copy Link'}
            </button>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  resetAllFilters(defaultDatePreset);
                  onResetNotice?.('Filters reset to default.');
                }}
                className="inline-flex items-center gap-1 text-xs font-bold text-text-muted hover:text-text-main px-2.5 py-1.5 rounded-lg hover:bg-surface-hover cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            )}
          </div>
        </div>
      )}

      {(slicers.length > 0 || activeContextItems.length > 0 || filterNotice) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-text-muted border-t border-card-border/70 pt-2">
          <span role="status" className="font-medium">
            {activeContextItems.length > 0
              ? `Active filter context: ${activeContextItems.join(' · ')}`
              : `Filter context: Default (${defaultPresetLabel})`}
          </span>
          {filterNotice && (
            <span role="status" className="inline-flex items-center gap-1.5 rounded-lg bg-warning-soft border border-warning-line px-2.5 py-0.5 text-[11px] font-semibold text-warning-ink">
              {filterNotice}
              {onDismissNotice && (
                <button
                  type="button"
                  onClick={onDismissNotice}
                  aria-label="Dismiss filter notice"
                  className="hover:text-warning-ink cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
