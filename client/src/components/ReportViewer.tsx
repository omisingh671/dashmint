'use client';

import React, { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import api, { API_BASE_URL } from '@/lib/api';
import { Download, Search, ChevronUp, ChevronDown, RefreshCw, AlertCircle, Layers, X } from 'lucide-react';
import { formatDisplayName } from '@/lib/utils';
import PaginationBar from '@/components/PaginationBar';
import ReportJoinWarnings from '@/components/ReportJoinWarnings';
import TableCellValue from '@/components/TableCellValue';
import { getApiErrorMessage } from '@/lib/types';
import { snapshotLabel, type SnapshotContext } from '@/lib/biTypes';

export interface AssignedReport {
  id: string;
  dashboardId: string;
  name: string;
  description?: string | null;
  assignments: Array<{ userId: string; canExport: boolean }>;
}

interface ReportResult {
  columns: Array<{ name: string; displayName: string; type: string; isPrimaryKey?: boolean }>;
  data: Array<Record<string, unknown>>;
  totalCount: number;
  joinWarnings?: string[];
  snapshot?: SnapshotContext;
  businessDate?: { field: string; role: string };
}

export default function ReportViewer({ reportId }: { reportId: string }) {
  // Search/Sort/Page State
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState('');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('ASC');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [snapshotSelection, setSnapshotSelection] = useState<{ reportId: string; date: string; from?: string }>();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const asOf = snapshotSelection?.reportId === reportId ? snapshotSelection.date : undefined;
  const snapshotFrom = snapshotSelection?.reportId === reportId ? snapshotSelection.from : undefined;

  // Debounce search input
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1); // reset page on search
    }, 400);

    return () => clearTimeout(handler);
  }, [search]);

  const { data: userData } = useQuery({
    queryKey: ['auth-me'],
    queryFn: () => api.get<{ user: { id: string; globalRole: string } }>('/auth/me').then(res => res.data)
  });
  const user = userData?.user;

  // Fetch Report configuration details
  const { data: report, isLoading: rl, error: reportError } = useQuery<AssignedReport>({
    queryKey: ['report-config', reportId],
    queryFn: () => api.get(`/reports/${reportId}`).then(res => res.data)
  });

  // Fetch Report dynamic query records using React Query
  const { data: queryData, isLoading: ql, isFetching, dataUpdatedAt, error, refetch } = useQuery<ReportResult>({
    queryKey: ['report-records', reportId, page, limit, debouncedSearch, sortBy, sortOrder, asOf, snapshotFrom],
    queryFn: ({ signal }) =>
      api
        .get(`/reports/${reportId}/query`, {
          signal,
          params: {
            page,
            limit,
            asOf,
            snapshotFrom,
            search: debouncedSearch || undefined,
            sortBy: sortBy || undefined,
            sortOrder
          }
        })
        .then(res => res.data),
    enabled: !!report
  });

  // Determine export permissions
  const isSuperAdmin = user?.globalRole === 'SUPER_ADMIN';
  const myAssignment = report?.assignments.find(a => a.userId === user?.id);
  const canExport = isSuperAdmin || myAssignment?.canExport === true;

  const handleSort = (columnName: string) => {
    setPage(1);
    if (sortBy === columnName) {
      setSortOrder(prev => (prev === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortBy(columnName);
      setSortOrder('ASC');
    }
  };

  const handleExportCSV = async () => {
    if (!canExport || exporting) return;
    setExportError('');
    setExporting(true);
    try {
      const url = new URL(`${API_BASE_URL}/reports/${reportId}/export`);
      url.searchParams.set('csvFormat', 'spreadsheet');
      if (queryData?.snapshot) url.searchParams.set('asOf', queryData.snapshot.asOfDate);
      if (queryData?.snapshot?.fromDate) url.searchParams.set('snapshotFrom', queryData.snapshot.fromDate);
      if (debouncedSearch) url.searchParams.append('search', debouncedSearch);
      if (sortBy) {
        url.searchParams.append('sortBy', sortBy);
        url.searchParams.append('sortOrder', sortOrder);
      }

      const res = await fetch(url.toString(), { credentials: 'include' });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error || `Export failed (HTTP ${res.status})`);
      }

      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const safeName = (report?.name || 'report').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'report';
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `${safeName}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Failed to export CSV');
    } finally {
      setExporting(false);
    }
  };

  const loading = rl || ql || isFetching;

  if (reportError || error) {
    return (
      <div className="p-8 flex-1 flex flex-col justify-center items-center">
        <div className="max-w-md bg-danger-soft border border-danger-line p-6 rounded-2xl text-center space-y-4">
          <AlertCircle className="h-10 w-10 text-danger mx-auto" />
          <h2 className="text-lg font-bold text-danger-ink">Report unavailable</h2>
          <p role="alert" className="text-danger-ink text-sm leading-relaxed">
            {getApiErrorMessage(reportError || error, 'Could not load the report. Contact your administrator if the problem continues.')}
          </p>
          {!reportError && (
            <button
              onClick={() => refetch()}
              className="rounded-lg bg-card-bg hover:bg-surface-subtle text-text-main border border-card-border px-4 py-2 text-xs font-semibold cursor-pointer shadow-sm"
            >
              Retry Query
            </button>
          )}
          {asOf && <button type="button" className="ml-2 text-sm underline" onClick={() => setSnapshotSelection(undefined)}>Use default snapshot date</button>}
        </div>
      </div>
    );
  }

  const columns = queryData?.columns || [];
  const rows = queryData?.data || [];
  const totalCount = queryData?.totalCount || 0;
  const totalPages = Math.ceil(totalCount / limit) || 1;

  return (
    <div className="p-6 lg:p-10 space-y-6 flex-1 flex flex-col min-h-0 min-w-0 w-full max-w-full relative">
      <div className="absolute top-[10%] right-[10%] w-75 h-75 rounded-full bg-accent/5 blur-[90px] pointer-events-none"></div>

      {/* Title bar */}
      <div className="select-none relative z-10">
        <h1 className="text-2xl font-black text-text-main tracking-tight flex items-center gap-2">
          <Layers className="h-6 w-6 text-accent" />
          {report?.name || 'Loading Report...'}
        </h1>
        {report?.description && (
          <p className="text-xs text-text-muted mt-1 leading-relaxed max-w-2xl font-medium">
            {report.description}
          </p>
        )}
      </div>

      {/* Search & Actions Card */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-card-bg border border-card-border rounded-2xl p-3.5 sm:p-4 relative z-10 shadow-sm">
        <div className="relative w-full sm:max-w-md">
          <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none">
            <Search className="h-4 w-4 text-text-muted" />
          </span>
          <input
            type="text"
            aria-label="Search report"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="block w-full rounded-xl border border-card-border bg-card-bg pl-10 pr-9 py-2 text-sm text-text-main placeholder-slate-400"
            placeholder="Quick search on string fields..."
          />
          {search && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearch('');
                setDebouncedSearch('');
                setPage(1);
              }}
              className="absolute inset-y-0 right-0 flex items-center pr-3 text-text-muted hover:text-text-main cursor-pointer"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5 flex-wrap shrink-0">
          {dataUpdatedAt > 0 && (
            <span className="text-[11px] font-medium text-text-muted tabular-nums">
              Updated {new Date(dataUpdatedAt).toLocaleTimeString()}
            </span>
          )}
          <button
            type="button"
            disabled={isFetching}
            onClick={() => refetch()}
            aria-label="Refresh report rows"
            title="Re-fetch latest rows from database"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-card-bg hover:bg-surface-subtle px-3.5 py-2 text-xs font-bold text-text-main border border-card-border shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 text-accent ${isFetching ? 'animate-spin' : ''}`} />
            {isFetching ? 'Refreshing...' : 'Refresh'}
          </button>

          {canExport && (
            <button
              type="button"
              onClick={() => void handleExportCSV()}
              disabled={exporting || rows.length === 0 || search !== debouncedSearch}
              className="flex items-center justify-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-4 py-2 text-xs font-bold text-on-accent shadow-lg shadow-accent/10 border border-accent-line/10 disabled:opacity-40 disabled:pointer-events-none transition-all cursor-pointer"
            >
              <Download className="h-4 w-4" />
              {exporting ? 'Exporting...' : 'Export CSV'}
            </button>
          )}
        </div>
      </div>

      {exportError && (
        <div role="alert" className="rounded-xl border border-danger-line bg-danger-soft px-4 py-2.5 text-xs font-semibold text-danger-ink flex items-center gap-2 relative z-10">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{exportError}</span>
        </div>
      )}

      {queryData?.snapshot && (
        <form key={`${queryData.snapshot.fromDate}-${queryData.snapshot.asOfDate}`} className="flex flex-wrap items-end gap-3 text-sm" onSubmit={event => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          setSnapshotSelection({ reportId, date: String(values.get('asOf')), from: String(values.get('snapshotFrom') ?? '') || undefined });
          setPage(1);
        }}>
          {queryData.snapshot.fromDate && <label className="flex flex-col gap-1">
            Inventory trend start
            <input type="date" name="snapshotFrom" min="1000-01-01" max="9999-12-30" required defaultValue={queryData.snapshot.fromDate}
              className="rounded-lg border border-card-border bg-card-bg px-3 py-2" />
          </label>}
          <label className="flex flex-col gap-1">
            {queryData.snapshot.fromDate ? 'Inventory trend end' : 'Inventory as-of date'}
            <input type="date" name="asOf" min="1000-01-01" max="9999-12-30" required defaultValue={queryData.snapshot.asOfDate}
              className="rounded-lg border border-card-border bg-card-bg px-3 py-2" />
          </label>
          <button type="submit" className="rounded-lg border border-card-border bg-card-bg px-3 py-2 font-semibold">Apply {queryData.snapshot.fromDate ? 'dates' : 'date'}</button>
          <p role="status" className="pb-2 text-text-muted">{snapshotLabel(queryData.snapshot)}</p>
        </form>
      )}

      {queryData?.businessDate && <p className="text-sm text-text-muted">{queryData.businessDate.role} · {queryData.businessDate.field}</p>}
      <ReportJoinWarnings warnings={queryData?.joinWarnings} />

      {/* Data Table Container */}
      <div className="bg-card-bg border border-card-border rounded-2xl flex-1 flex flex-col min-h-0 min-w-0 w-full max-w-full shadow-md overflow-hidden relative z-10">
        {loading && (
          <div role="status" aria-label="Loading report rows" className="absolute inset-x-0 top-0 bottom-16 pointer-events-none bg-card-bg/50 backdrop-blur-[2px] flex items-center justify-center z-20">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent"></div>
          </div>
        )}

        <div
          tabIndex={0}
          aria-label={`${report?.name || 'Report'} records table`}
          className="flex-1 overflow-x-auto min-h-0 w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-busy={loading}
        >
          <table className="min-w-full divide-y divide-card-border">
            <thead className="bg-surface-subtle select-none border-b border-card-border">
              <tr>
                {columns.length > 0 && (
                  <th
                    scope="col"
                    className="px-6 py-4.5 text-left text-xs font-extrabold normal-case tracking-wider text-text-muted whitespace-nowrap"
                  >
                    #SN
                  </th>
                )}
                {columns.map(col => (
                  <th
                    key={col.name}
                    scope="col"
                    aria-sort={sortBy === col.name ? (sortOrder === 'ASC' ? 'ascending' : 'descending') : undefined}
                    className="px-6 py-4.5 text-left text-xs font-extrabold normal-case tracking-wider text-text-muted whitespace-nowrap"
                  >
                    <button type="button" onClick={() => handleSort(col.name)} className="flex items-center gap-1.5 whitespace-nowrap cursor-pointer hover:text-text-main">
                      <span>{formatDisplayName(col.displayName)}</span>
                      {sortBy === col.name ? (
                        sortOrder === 'ASC' ? <ChevronUp className="h-3.5 w-3.5 text-accent shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 text-accent shrink-0" />
                      ) : (
                        <div className="h-3.5 w-3.5 opacity-0 group-hover:opacity-100 shrink-0" />
                      )}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border bg-card-bg">
              {rows.length > 0 ? (
                rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-surface-subtle transition-colors">
                    <td className="px-6 py-4 text-sm text-text-muted font-semibold whitespace-nowrap tabular-nums">
                      {(page - 1) * limit + rIdx + 1}
                    </td>
                    {columns.map(col => {
                      const value = row[col.name];
                      let displayVal = String(value === null || value === undefined ? '-' : value);
                      
                      // Format date strings
                      if (typeof value === 'string' && /date|timestamp/i.test(col.type)) {
                        const date = new Date(value);
                        if (!Number.isNaN(date.getTime())) displayVal = date.toLocaleString();
                      }

                      return (
                        <td key={col.name} className="px-6 py-4 text-sm text-text-main font-medium whitespace-nowrap">
                          <TableCellValue
                            value={displayVal}
                            columnLabel={formatDisplayName(col.displayName)}
                            isPrimaryKey={col.isPrimaryKey}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={columns.length + 1} className="p-16 text-center text-text-muted text-sm font-medium">
                    {loading ? 'Fetching report records...' : 'No records found matching report criteria.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination footer */}
        <PaginationBar
          page={page}
          totalPages={totalPages}
          totalCount={queryData?.totalCount}
          pageSize={limit}
          pageSizeOptions={[10, 15, 25, 50, 100]}
          loading={loading}
          onPageChange={setPage}
          onPageSizeChange={(nextLimit) => {
            setLimit(nextLimit);
            setPage(1);
          }}
        />
      </div>
    </div>
  );
}
