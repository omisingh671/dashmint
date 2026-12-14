'use client';

import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, AlertCircle, ChevronUp, ChevronDown } from 'lucide-react';
import api, { API_BASE_URL } from '@/lib/api';
import { getApiErrorMessage } from '@/lib/types';
import { getWidgetErrorHint } from '@/lib/biErrorHint';
import TableCellValue from '@/components/TableCellValue';
import WidgetFilterInspector from './WidgetFilterInspector';
import {
  DashboardWidgetModel,
  WidgetFilter,
  WidgetQueryConfig,
  WidgetQueryResult,
  WidgetVisualConfig,
  formatBiValue,
  safeParseJson
} from '@/lib/biTypes';

interface TableWidgetProps {
  dashboardId: string;
  widget: DashboardWidgetModel;
  result?: WidgetQueryResult;
  isLoading: boolean;
  canExport: boolean;
  currencySymbol?: string;
  runtimeSlicers: WidgetFilter[];
  runtimeCrossFilters: WidgetFilter[];
  viewerScope?: string | null;
  preview?: boolean;
}

export default function TableWidget({
  dashboardId,
  widget,
  result,
  isLoading,
  canExport,
  currencySymbol = '$',
  runtimeSlicers,
  runtimeCrossFilters,
  viewerScope,
  preview = false
}: TableWidgetProps) {
  const visual = safeParseJson<WidgetVisualConfig>(widget.visualConfigJson, {});

  const captionId = useId();
  const [sort, setSort] = useState<{ sortBy: string; sortOrder: 'ASC' | 'DESC' }>();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  const request = {
    dashboardId,
    ...(preview ? {
      title: widget.title,
      queryConfig: safeParseJson<WidgetQueryConfig>(widget.queryConfigJson, { baseTable: '' }),
      presentation: { widgetType: 'table', format: visual.format }
    } : { pageId: widget.pageId, widgetId: widget.id }),
    runtime: { slicers: runtimeSlicers, crossFilters: runtimeCrossFilters, ...sort }
  };
  const sortedQuery = useQuery({
    queryKey: ['widget-table-sort', dashboardId, viewerScope, widget.queryConfigJson, request],
    queryFn: ({ signal }) => api.post<WidgetQueryResult>(preview ? '/widgets/preview' : '/widgets/query', request, { signal })
      .then(response => response.data),
    enabled: Boolean(sort && (preview || viewerScope)),
    retry: false
  });
  const tableResult = sort ? sortedQuery.data : result;
  const columns = tableResult?.columns ?? result?.columns ?? [];
  const rows = tableResult?.data ?? [];
  const loading = sort ? sortedQuery.isPending : isLoading;
  const error = sortedQuery.isError
    ? getApiErrorMessage(sortedQuery.error, 'Could not sort this table. Try again.')
    : tableResult?.error;
  const unappliedFilters = tableResult?.unappliedFilters;
  const exportDisabled = exporting || loading || sortedQuery.isFetching || !rows.length || Boolean(error || unappliedFilters?.length);

  const handleSort = (key: string) => {
    setExportError('');
    setSort(previous => ({ sortBy: key, sortOrder: previous?.sortBy === key && previous.sortOrder === 'DESC' ? 'ASC' : 'DESC' }));
  };

  const handleExport = async () => {
    if (!canExport || exportDisabled) return;
    setExporting(true);
    setExportError('');
    try {
      const path = preview ? 'preview/export' : 'export';
      const res = await fetch(`${API_BASE_URL}/widgets/${path}?csvFormat=spreadsheet`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request)
      });
      if (!res.ok) {
        const error = await res.json().catch(() => null) as { error?: string } | null;
        setExportError(error?.error || 'Could not export this widget. Try again.');
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) throw new Error('The browser could not open the export stream.');
      const chunks: ArrayBuffer[] = [];
      const maxBytes = 32 * 1024 * 1024;
      let bytes = 0;
      try {
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
          bytes += part.value.byteLength;
          if (bytes > maxBytes) {
            await reader.cancel();
            throw new Error('This widget export is larger than 32 MB. Apply filters to reduce the export size.');
          }
          chunks.push(new Uint8Array(part.value).buffer);
        }
      } finally {
        reader.releaseLock();
      }
      const blob = new Blob(chunks, { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${widget.title.toLowerCase().replace(/[^a-z0-9]/g, '_')}_export.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not export this widget. Try again.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="bg-card-bg border border-card-border rounded-2xl p-5 shadow-sm hover:shadow-md transition-shadow h-full flex flex-col">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h3 className="text-sm font-black text-text-main tracking-tight truncate">{widget.title}</h3>
          {widget.subtitle && (
            <p className="text-[11px] text-text-muted truncate mt-0.5">{widget.subtitle}</p>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 shrink-0">
          {sort && (
            <button
              type="button"
              onClick={() => { setSort(undefined); setExportError(''); }}
              className="px-2 py-1 text-[11px] font-bold text-text-muted hover:text-text-main"
            >
              Reset sort
            </button>
          )}
          {canExport && (
            <button
              type="button"
              onClick={handleExport}
              disabled={exportDisabled}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover border border-card-border text-[11px] font-bold text-text-main cursor-pointer disabled:opacity-40"
            >
              <Download aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
              {exporting ? 'Exporting...' : 'CSV · All matching rows'}
            </button>
          )}
        </div>
      </div>

      {exportError && <p role="alert" className="mb-2 text-xs text-danger-ink">{exportError}</p>}
      {unappliedFilters?.length ? (
        <p role="status" className="mb-2 rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-ink">
          Filters not applied to {widget.title}: {unappliedFilters.join(', ')}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {sort && !loading && !error && `Sorted by ${columns.find(col => col.key === sort.sortBy)?.displayName}, ${sort.sortOrder === 'ASC' ? 'ascending' : 'descending'}. ${rows.length} rows shown.`}
      </p>
      <span id={`${captionId}-sort`} className="sr-only">Sortable</span>
      <div className="flex-1 overflow-auto min-h-55 max-h-85 border border-card-border rounded-xl"
        role={columns.length ? 'region' : undefined} aria-labelledby={columns.length ? captionId : undefined}
        tabIndex={columns.length ? 0 : undefined}>
        {!columns.length && loading ? (
          <div className="h-full min-h-50 flex items-center justify-center">
            <div role="status" aria-label="Loading rows" className="h-7 w-7 animate-spin rounded-full border-3 border-accent border-t-transparent" />
          </div>
        ) : !columns.length && error ? (() => {
          const hint = getWidgetErrorHint(error);
          return (
            <div role="alert" className="p-6 text-center text-xs space-y-2 max-w-md mx-auto">
              <AlertCircle aria-hidden="true" className="h-6 w-6 mx-auto text-danger" />
              <p className="text-danger font-medium">{error}</p>
              {hint && (
                <p className="rounded-lg border border-card-border bg-surface-subtle px-3 py-2 text-[11px] text-text-muted">
                  {hint}
                </p>
              )}
            </div>
          );
        })() : !columns.length ? (
          <div className="p-10 text-center text-xs text-text-muted font-medium">
            No matching records found.
          </div>
        ) : (
          <table className="min-w-full divide-y divide-card-border text-xs">
            <caption className="sr-only" id={captionId}>{widget.title}</caption>
            <thead className="bg-surface-subtle sticky top-0 z-10">
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={!loading && !error && sort?.sortBy === col.key ? (sort.sortOrder === 'ASC' ? 'ascending' : 'descending') : undefined}
                    className="text-left text-[10px] font-extrabold uppercase tracking-wider text-text-muted whitespace-nowrap"
                  >
                    <button type="button" aria-describedby={`${captionId}-sort`} onClick={() => handleSort(col.key)}
                      className="flex min-h-6 w-full items-center gap-1 px-3.5 py-2.5 text-left hover:text-text-main cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                      <span>{col.displayName}</span>
                      <ChevronUp aria-hidden="true" className="hidden h-3 w-3 text-accent in-aria-[sort=ascending]:block" />
                      <ChevronDown aria-hidden="true" className="hidden h-3 w-3 text-accent in-aria-[sort=descending]:block" />
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border bg-card-bg">
              {loading || error || !rows.length ? (
                <tr><td colSpan={columns.length} className="p-10 text-center text-xs text-text-muted">
                  {loading ? <span role="status">{sort ? 'Sorting rows…' : 'Loading rows…'}</span> :
                    error ? <span role="alert" className="text-danger">{error}</span> : 'No matching records found.'}
                </td></tr>
              ) : rows.map((row, idx) => (
                <tr key={idx} className="hover:bg-surface-subtle/80 transition-colors">
                  {columns.map((col) => {
                    const raw = row[col.key];
                    const fmt = col.format || (col.type.toLowerCase().includes('date') ? 'date' : 'default');
                    const display = formatBiValue(raw, fmt, col.currencyCode ? `${col.currencyCode} ` : visual.currencySymbol || currencySymbol);
                    return (
                      <td
                        key={col.key}
                        className={`px-3.5 py-2.5 whitespace-nowrap ${
                          col.role === 'metric' ? 'font-bold text-text-main tabular-nums' : 'text-text-main font-medium'
                        }`}
                      >
                        <TableCellValue
                          value={display}
                          columnLabel={col.displayName}
                          maxLength={38}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {!loading && !error && tableResult?.filterContext && (
        <div className="mt-3"><WidgetFilterInspector title={widget.title} context={tableResult.filterContext} /></div>
      )}
    </div>
  );
}
