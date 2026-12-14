'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ChevronLeft, ChevronRight, X } from 'lucide-react';
import api from '@/lib/api';
import {
  DrillStep,
  WidgetFilter,
  WidgetQueryResult,
  formatBiValue
} from '@/lib/biTypes';
import { getApiErrorMessage } from '@/lib/types';

interface DrillThroughResponse extends WidgetQueryResult {
  title: string;
  baseTable: string;
  page: number;
  limit: number;
}

interface DrillThroughDialogProps {
  isOpen: boolean;
  onClose: () => void;
  dashboardId: string;
  pageId: string;
  widgetId: string;
  widgetTitle: string;
  currencySymbol?: string;
  clickedValue?: string;
  drillPath?: DrillStep[];
  runtimeSlicers: WidgetFilter[];
  runtimeCrossFilters: WidgetFilter[];
}

export default function DrillThroughDialog({
  isOpen,
  onClose,
  dashboardId,
  pageId,
  widgetId,
  widgetTitle,
  currencySymbol = '$',
  clickedValue,
  drillPath,
  runtimeSlicers,
  runtimeCrossFilters
}: DrillThroughDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const tableCapId = useId();
  const [page, setPage] = useState(1);
  const limit = 25;

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (isOpen && !dlg.open) {
      setPage(1);
      dlg.showModal();
    } else if (!isOpen && dlg.open) {
      dlg.close();
    }
  }, [isOpen]);

  const query = useQuery<DrillThroughResponse>({
    queryKey: ['widget-drill-through', dashboardId, pageId, widgetId, clickedValue, drillPath, runtimeSlicers, runtimeCrossFilters, page],
    queryFn: () =>
      api.post<DrillThroughResponse>('/widgets/drill-through', {
        dashboardId,
        pageId,
        widgetId,
        clickedValue,
        page,
        limit,
        runtime: {
          slicers: runtimeSlicers,
          crossFilters: runtimeCrossFilters,
          ...(drillPath?.length ? { drillPath } : {})
        }
      }).then(r => r.data),
    enabled: isOpen && Boolean(dashboardId && pageId && widgetId)
  });

  const rows = query.data?.data ?? [];
  const cols = query.data?.columns ?? [];
  const totalCount = query.data?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[min(96vw,1040px)] max-h-[88vh] rounded-2xl border border-card-border bg-card-bg p-0 text-text-main shadow-2xl backdrop:bg-black/50"
    >
      <div className="flex flex-col max-h-[88vh]">
        <div className="flex items-start justify-between gap-3 border-b border-card-border px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-black text-text-main truncate">
              Detail Rows: {widgetTitle}
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              {clickedValue ? `Filtered to "${clickedValue}" · ` : ''}
              {query.data?.baseTable ? `Source table: ${query.data.baseTable} · ` : ''}
              {totalCount.toLocaleString()} matching record(s)
            </p>
          </div>
          <button
            type="button"
            aria-label="Close detail rows dialog"
            onClick={() => dialogRef.current?.close()}
            className="rounded-lg border border-card-border p-1.5 text-text-muted hover:bg-surface-subtle hover:text-text-main cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-5">
          {query.isLoading ? (
            <div role="status" className="flex items-center justify-center py-12">
              <div className="h-7 w-7 animate-spin rounded-full border-3 border-accent border-t-transparent" />
              <span className="sr-only">Loading underlying detail rows...</span>
            </div>
          ) : query.isError ? (
            <div role="alert" className="flex items-center gap-2 rounded-xl border border-danger-line bg-danger-soft p-4 text-xs font-semibold text-danger-ink">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{getApiErrorMessage(query.error, 'Could not load underlying detail rows.')}</span>
            </div>
          ) : rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-text-muted">
              No underlying records match the current selection and dashboard filters.
            </p>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-labelledby={tableCapId}
              className="overflow-auto rounded-xl border border-card-border"
            >
              <table className="w-full border-separate border-spacing-0 text-left text-xs">
                <caption id={tableCapId} className="sr-only">
                  Underlying visible detail records for {widgetTitle}
                </caption>
                <thead className="sticky top-0 z-10 bg-surface-subtle text-text-muted">
                  <tr>
                    {cols.map(col => (
                      <th key={col.key} scope="col" className="whitespace-nowrap border-b border-card-border px-3 py-2 font-bold">
                        {col.displayName}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-surface-subtle/60">
                      {cols.map((col, colIdx) => {
                        const formatted = formatBiValue(row[col.key], col.format || 'default', currencySymbol);
                        return colIdx === 0 ? (
                          <th key={col.key} scope="row" className="whitespace-nowrap border-t border-card-border px-3 py-2 font-semibold text-text-main">
                            {formatted}
                          </th>
                        ) : (
                          <td key={col.key} className="whitespace-nowrap border-t border-card-border px-3 py-2 text-text-main">
                            {formatted}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-card-border px-5 py-3 text-xs text-text-muted">
          <span>Page {page} of {totalPages}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || query.isFetching}
              onClick={() => setPage(p => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-card-border bg-card-bg px-2.5 py-1 font-semibold text-text-main hover:bg-surface-subtle disabled:opacity-50 cursor-pointer"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages || query.isFetching}
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-card-border bg-card-bg px-2.5 py-1 font-semibold text-text-main hover:bg-surface-subtle disabled:opacity-50 cursor-pointer"
            >
              Next <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
