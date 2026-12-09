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
    <label className="flex items-center gap-1.5 bg-slate-50 border border-card-border rounded-xl px-2.5 py-1.5">
      <span className="text-[11px] font-bold text-text-muted whitespace-nowrap">{slicer.label}:</span>
      <select
        disabled={isLoading || isError}
        value={selected[0] || ''}
        onChange={(e) => {
          const val = e.target.value;
          setDropdownValues(slicer.id, val ? [val] : []);
        }}
        className="bg-transparent text-xs font-bold text-text-main focus:outline-none cursor-pointer max-w-37.5"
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
}

const DATE_PRESETS: Array<{ value: DatePreset; label: string }> = [
  { value: 'all', label: 'All Time' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
  { value: '90d', label: '90D' },
  { value: 'ytd', label: 'YTD' },
  { value: 'custom', label: 'Custom' }
];

export default function SlicerBar({ dashboardId, pageId, slicers, hasPageCrossFilter }: SlicerBarProps) {
  const dateRange = useBiFilterStore((s) => s.dateRange);
  const setDatePreset = useBiFilterStore((s) => s.setDatePreset);
  const setCustomDateRange = useBiFilterStore((s) => s.setCustomDateRange);
  const dropdownSelections = useBiFilterStore((s) => s.dropdownSelections);
  const crossFilter = useBiFilterStore((s) => hasPageCrossFilter ? s.crossFilter : null);
  const clearCrossFilter = useBiFilterStore((s) => s.clearCrossFilter);
  const resetAllFilters = useBiFilterStore((s) => s.resetAllFilters);

  const dateSlicer = slicers.find(s => s.type === 'dateRange');
  const dropdownSlicers = slicers.filter(s => s.type === 'dropdown');

  const hasActiveFilters =
    (Boolean(dateSlicer) && dateRange.preset !== 'all') ||
    dropdownSlicers.some(slicer => (dropdownSelections[slicer.id]?.length ?? 0) > 0) ||
    crossFilter !== null;

  if (slicers.length === 0 && !crossFilter) return null;

  return (
    <div className="bg-white border border-card-border rounded-2xl px-4 py-3 shadow-xs flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-text-muted pr-1">
          <Filter className="h-3.5 w-3.5 text-indigo-600" />
          Filters
        </div>

        {dateSlicer && (
          <div className="flex flex-wrap items-center gap-2 max-w-full">
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl border border-card-border max-w-full">
              <Calendar className="h-3.5 w-3.5 text-indigo-600 ml-1.5 mr-0.5 shrink-0" />
              {DATE_PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setDatePreset(p.value)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all whitespace-nowrap ${
                    dateRange.preset === p.value
                      ? 'bg-white text-indigo-600 shadow-xs'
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
                  value={dateRange.from}
                  onChange={(e) => setCustomDateRange(e.target.value, dateRange.to)}
                  className="border border-card-border rounded-lg px-2 py-1 text-xs bg-white"
                />
                <span className="text-text-muted">to</span>
                <input
                  type="date"
                  value={dateRange.to}
                  onChange={(e) => setCustomDateRange(dateRange.from, e.target.value)}
                  className="border border-card-border rounded-lg px-2 py-1 text-xs bg-white"
                />
              </div>
            )}
          </div>
        )}

        {dropdownSlicers.map((s) => (
          <DropdownSlicer key={s.id} dashboardId={dashboardId} pageId={pageId} slicer={s} />
        ))}

        {crossFilter && (
          <button
            type="button"
            onClick={clearCrossFilter}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-bold hover:bg-indigo-100 cursor-pointer"
          >
            <span>{crossFilter.label}</span>
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {hasActiveFilters && (
        <button
          type="button"
          onClick={() => resetAllFilters(dateSlicer?.defaultPreset || 'all')}
          className="inline-flex items-center gap-1 text-xs font-bold text-text-muted hover:text-text-main px-2.5 py-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>
      )}
    </div>
  );
}
