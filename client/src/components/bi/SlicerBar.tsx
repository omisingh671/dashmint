'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '@/lib/api';
import { Calendar, Filter, RotateCcw, X } from 'lucide-react';
import { DatePreset, SlicerConfig } from '@/lib/biTypes';
import { useBiFilterStore } from '@/store/biFilterStore';

interface DropdownSlicerProps {
  dashboardId: string;
  pageId: string;
  slicer: SlicerConfig;
}

function DropdownSlicer({ dashboardId, pageId, slicer }: DropdownSlicerProps) {
  const dropdownSelections = useBiFilterStore((s) => s.dropdownSelections);
  const setDropdownValues = useBiFilterStore((s) => s.setDropdownValues);

  const selected = dropdownSelections[slicer.id] || [];

  const { data, isLoading, isError } = useQuery<{ values: string[] }>({
    queryKey: ['slicer-options', dashboardId, pageId, slicer.id, slicer.table, slicer.field],
    queryFn: () =>
      api
        .post<{ values: string[] }>('/widgets/slicer-options', {
          dashboardId,
          pageId,
          slicerId: slicer.id,
          limit: 100
        })
        .then(res => res.data),
    staleTime: 60_000
  });

  const options = data?.values || [];

  return (
    <label className="flex items-center gap-1.5 bg-surface-subtle border border-card-border rounded-xl px-2.5 py-1.5">
      <span className="text-[11px] font-bold text-text-muted whitespace-nowrap">{slicer.label}:</span>
      <select
        disabled={isLoading || isError}
        value={selected[0] || ''}
        onChange={(e) => {
          const val = e.target.value;
          setDropdownValues(slicer.id, val ? [val] : []);
        }}
        className="max-w-37.5 cursor-pointer rounded-sm bg-transparent text-xs font-bold text-text-main focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        <option value="">{isError ? 'Unavailable' : isLoading ? 'Loading…' : 'All'}</option>
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    </label>
  );
}

interface SlicerBarProps {
  dashboardId: string;
  pageId: string;
  slicers: SlicerConfig[];
  hasPageCrossFilter: boolean;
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
  { value: 'custom', label: 'Custom' }
];

export default function SlicerBar({
  dashboardId,
  pageId,
  slicers,
  hasPageCrossFilter,
  filterNotice,
  onDismissNotice,
  onResetNotice
}: SlicerBarProps) {
  const dateRange = useBiFilterStore((s) => s.dateRange);
  const roleDateRanges = useBiFilterStore((s) => s.roleDateRanges);
  const setRoleDateRange = useBiFilterStore((s) => s.setRoleDateRange);
  const setDatePreset = useBiFilterStore((s) => s.setDatePreset);
  const setCustomDateRange = useBiFilterStore((s) => s.setCustomDateRange);
  const dropdownSelections = useBiFilterStore((s) => s.dropdownSelections);
  const crossFilter = useBiFilterStore((s) => hasPageCrossFilter ? s.crossFilter : null);
  const clearCrossFilter = useBiFilterStore((s) => s.clearCrossFilter);
  const resetAllFilters = useBiFilterStore((s) => s.resetAllFilters);

  const [dateSlicer, ...extraDates] = slicers.filter(s => s.type === 'dateRange');
  const dropdownSlicers = slicers.filter(s => s.type === 'dropdown');
  const defaultDatePreset = dateSlicer?.defaultPreset || 'all';

  const hasActiveFilters =
    (Boolean(dateSlicer) && dateRange.preset !== defaultDatePreset) ||
    extraDates.some(slicer => roleDateRanges[slicer.id]?.from || roleDateRanges[slicer.id]?.to) ||
    dropdownSlicers.some(slicer => (dropdownSelections[slicer.id]?.length ?? 0) > 0) ||
    crossFilter !== null;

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

  if (slicers.length === 0 && !crossFilter && !filterNotice) return null;

  const defaultPresetLabel = DATE_PRESETS.find(p => p.value === defaultDatePreset)?.label || 'All Time';

  return (
    <div className="bg-card-bg border border-card-border rounded-2xl px-4 py-3 shadow-xs space-y-2">
      {(slicers.length > 0 || crossFilter) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-text-muted pr-1">
              <Filter className="h-3.5 w-3.5 text-accent" />
              Filters
            </div>

            {dateSlicer && (
              <div className="flex flex-wrap items-center gap-2 max-w-full">
                <div role="group" aria-label={dateSlicer.label} className="flex flex-wrap items-center gap-1 bg-surface-hover p-1 rounded-xl border border-card-border max-w-full">
                  <Calendar className="h-3.5 w-3.5 text-accent ml-1.5 mr-0.5 shrink-0" />
                  {DATE_PRESETS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => setDatePreset(p.value)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all whitespace-nowrap ${
                        dateRange.preset === p.value
                          ? 'bg-card-bg text-accent shadow-xs'
                          : 'text-text-muted hover:text-text-main'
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
