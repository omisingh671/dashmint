'use client';

import React, { useState } from 'react';
import { Download, AlertCircle, ChevronUp, ChevronDown } from 'lucide-react';
import { API_BASE_URL } from '@/lib/api';
import TableCellValue from '@/components/TableCellValue';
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
  preview = false
}: TableWidgetProps) {
  const visual = safeParseJson<WidgetVisualConfig>(widget.visualConfigJson, {});

  const [localSortKey, setLocalSortKey] = useState<string>('');
  const [localSortDir, setLocalSortDir] = useState<'ASC' | 'DESC'>('DESC');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  const columns = result?.columns || [];

  const rows = React.useMemo(() => {
    const rawRows = result?.data || [];
    if (!localSortKey) return rawRows;
    return [...rawRows].sort((a, b) => {
      const av = a[localSortKey];
      const bv = b[localSortKey];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv));
      return localSortDir === 'ASC' ? cmp : -cmp;
    });
  }, [result?.data, localSortKey, localSortDir]);

  const handleSort = (key: string) => {
    if (localSortKey === key) {
      setLocalSortDir(prev => (prev === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setLocalSortKey(key);
      setLocalSortDir('DESC');
    }
  };

  const handleExport = async () => {
    if (!canExport || exporting) return;
    setExporting(true);
    setExportError('');
    try {
      const path = preview ? 'preview/export' : 'export';
      const definition = preview
        ? { title: widget.title, queryConfig: safeParseJson<WidgetQueryConfig>(widget.queryConfigJson, { baseTable: '' }) }
        : { pageId: widget.pageId, widgetId: widget.id };
      const res = await fetch(`${API_BASE_URL}/widgets/${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dashboardId,
          ...definition,
          runtime: {
            slicers: runtimeSlicers,
            crossFilters: runtimeCrossFilters
          }
        })
      });
      if (!res.ok) {
        const error = await res.json().catch(() => null) as { error?: string } | null;
        setExportError(error?.error || 'Could not export this widget. Try again.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${widget.title.toLowerCase().replace(/[^a-z0-9]/g, '_')}_export.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError('Could not export this widget. Try again.');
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

        {canExport && (
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting || rows.length === 0 || Boolean(result?.unappliedFilters?.length)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover border border-card-border text-[11px] font-bold text-text-main cursor-pointer disabled:opacity-40 shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-accent" />
            {exporting ? 'Exporting...' : 'CSV'}
          </button>
        )}
      </div>

      {exportError && <p role="alert" className="mb-2 text-xs text-danger-ink">{exportError}</p>}
      <div className="flex-1 overflow-auto min-h-55 max-h-85 border border-card-border rounded-xl">
        {isLoading ? (
          <div className="h-full min-h-50 flex items-center justify-center">
            <div className="h-7 w-7 animate-spin rounded-full border-3 border-accent border-t-transparent" />
          </div>
        ) : result?.error ? (
          <div className="p-6 text-center text-xs text-danger space-y-2">
            <AlertCircle className="h-6 w-6 mx-auto" />
            <p>{result.error}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center text-xs text-text-muted font-medium">
            No matching records found.
          </div>
        ) : (
          <table className="min-w-full divide-y divide-card-border text-xs">
            <thead className="bg-surface-subtle sticky top-0 z-10">
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    onClick={() => handleSort(col.key)}
                    className="px-3.5 py-2.5 text-left text-[10px] font-extrabold uppercase tracking-wider text-text-muted cursor-pointer hover:text-text-main select-none whitespace-nowrap"
                  >
                    <div className="flex items-center gap-1">
                      <span>{col.displayName}</span>
                      {localSortKey === col.key &&
                        (localSortDir === 'ASC' ? (
                          <ChevronUp className="h-3 w-3 text-accent" />
                        ) : (
                          <ChevronDown className="h-3 w-3 text-accent" />
                        ))}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border bg-card-bg">
              {rows.map((row, idx) => (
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
    </div>
  );
}
