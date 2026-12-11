'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import api, { API_BASE_URL } from '@/lib/api';
import { Download, Search, ChevronUp, ChevronDown, RefreshCw, AlertCircle, X } from 'lucide-react';
import { formatDisplayName } from '@/lib/utils';
import PaginationBar from '@/components/PaginationBar';
import TableCellValue from '@/components/TableCellValue';
import { SchemaModelMeta, getApiErrorMessage } from '@/lib/types';

interface DashboardDetailResponse {
  id: string;
  name: string;
  canManageDashboard?: boolean;
  models?: SchemaModelMeta[];
  assignments?: Array<{ permissionsJson: string }>;
}

interface TableColumnMeta {
  name: string;
  displayName: string;
  type: string;
  isPrimaryKey?: boolean;
}

interface TableRecordResponse {
  columns: TableColumnMeta[];
  data: Array<Record<string, unknown>>;
  totalCount: number;
}

function DynamicTableContent({ dashboardId, tableName }: { dashboardId: string; tableName: string }) {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState('');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('ASC');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(handler);
  }, [search]);

  const { data: dashboard, isLoading: dl } = useQuery<DashboardDetailResponse>({
    queryKey: ['dashboard', dashboardId],
    queryFn: () => api.get<DashboardDetailResponse>(`/dashboards/${dashboardId}`).then(res => res.data)
  });

  const { data: queryData, isLoading: ql, isFetching, dataUpdatedAt, isError, error, refetch } = useQuery<TableRecordResponse>({
    queryKey: ['table-records', dashboardId, tableName, page, limit, debouncedSearch, sortBy, sortOrder],
    queryFn: () =>
      api
        .get<TableRecordResponse>(`/query/${dashboardId}/${tableName}`, {
          params: {
            page,
            limit,
            search: debouncedSearch || undefined,
            sortBy: sortBy || undefined,
            sortOrder
          }
        })
        .then(res => res.data),
    placeholderData: keepPreviousData
  });

  const isSuperAdmin = dashboard?.canManageDashboard === true;
  let canExport = isSuperAdmin;
  if (!isSuperAdmin && dashboard?.assignments?.[0]?.permissionsJson) {
    try {
      const perms = JSON.parse(dashboard.assignments[0].permissionsJson) as { export?: boolean };
      canExport = perms.export === true;
    } catch {
      canExport = false;
    }
  }

  const currentModel = dashboard?.models?.find(m => m.name === tableName);
  const friendlyTableName = formatDisplayName(currentModel?.displayName || tableName);

  const handleSort = (columnName: string) => {
    setPage(1);
    if (sortBy === columnName) {
      setSortOrder(prev => (prev === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortBy(columnName);
      setSortOrder('ASC');
    }
  };

  const handleExportCSV = () => {
    if (!canExport) return;
    const url = new URL(`${API_BASE_URL}/query/${dashboardId}/${tableName}/export`);
    url.searchParams.set('csvFormat', 'spreadsheet');
    if (debouncedSearch) url.searchParams.append('search', debouncedSearch);
    if (sortBy) {
      url.searchParams.append('sortBy', sortBy);
      url.searchParams.append('sortOrder', sortOrder);
    }
    window.open(url.toString(), '_blank', 'noopener');
  };

  const loading = dl || ql || isFetching;

  if (isError) {
    return (
      <div className="p-8 flex-1 flex flex-col justify-center items-center">
        <div className="max-w-md bg-danger-soft border border-danger-line p-6 rounded-2xl text-center space-y-4">
          <AlertCircle className="h-10 w-10 text-danger mx-auto" />
          <h2 className="text-lg font-bold text-danger-ink">Database Query Failure</h2>
          <p role="alert" className="text-danger-ink text-sm leading-relaxed">
            {getApiErrorMessage(
              error,
              'Could not query data from the database. Verify connection parameters or column configurations.'
            )}
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="rounded-lg bg-card-bg hover:bg-surface-subtle text-text-main border border-card-border px-4 py-2 text-xs font-semibold cursor-pointer shadow-sm"
          >
            Retry Query
          </button>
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
      <div className="absolute top-[10%] right-[10%] w-75 h-75 rounded-full bg-accent/5 blur-[90px] pointer-events-none" />

      <div className="select-none relative z-10">
        <h1 className="text-2xl font-black text-text-main tracking-tight">{friendlyTableName}</h1>
        <p className="text-xs text-text-muted font-mono mt-1 flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          Physical Name: {tableName}
        </p>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-card-bg border border-card-border rounded-2xl p-3.5 sm:p-4 relative z-10 shadow-sm">
        <div className="relative w-full sm:max-w-md">
          <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none">
            <Search className="h-4 w-4 text-text-muted" />
          </span>
          <input
            type="text"
            aria-label={`Search ${friendlyTableName}`}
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
            aria-label="Refresh table rows"
            title="Re-fetch latest rows from database"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-card-bg hover:bg-surface-subtle px-3.5 py-2 text-xs font-bold text-text-main border border-card-border shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 text-accent ${isFetching ? 'animate-spin' : ''}`} />
            {isFetching ? 'Refreshing...' : 'Refresh'}
          </button>

          {canExport && (
            <button
              type="button"
              onClick={handleExportCSV}
              disabled={rows.length === 0}
              className="flex items-center justify-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-4 py-2 text-xs font-bold text-on-accent shadow-lg shadow-accent/10 border border-accent-line/10 disabled:opacity-40 disabled:pointer-events-none transition-all cursor-pointer"
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
          )}
        </div>
      </div>

      <div className="bg-card-bg border border-card-border rounded-2xl flex-1 flex flex-col min-h-0 min-w-0 w-full max-w-full shadow-md overflow-hidden relative z-10">
        {loading && (
          <div
            role="status"
            aria-label="Loading table rows"
            className="absolute inset-x-0 top-0 bottom-16 pointer-events-none bg-card-bg/50 backdrop-blur-[2px] flex items-center justify-center z-20"
          >
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
          </div>
        )}

        <div
          tabIndex={0}
          aria-label={`${friendlyTableName} records table`}
          aria-busy={loading}
          className="flex-1 overflow-x-auto min-h-0 w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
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
                {columns.map((col) => (
                  <th
                    key={col.name}
                    scope="col"
                    aria-sort={
                      sortBy === col.name ? (sortOrder === 'ASC' ? 'ascending' : 'descending') : undefined
                    }
                    className="px-6 py-4.5 text-left text-xs font-extrabold normal-case tracking-wider text-text-muted whitespace-nowrap"
                  >
                    <button
                      type="button"
                      onClick={() => handleSort(col.name)}
                      className="flex items-center gap-1.5 whitespace-nowrap cursor-pointer hover:text-text-main"
                    >
                      <span>{formatDisplayName(col.displayName)}</span>
                      {sortBy === col.name ? (
                        sortOrder === 'ASC' ? (
                          <ChevronUp aria-hidden="true" className="h-3.5 w-3.5 text-accent shrink-0" />
                        ) : (
                          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-accent shrink-0" />
                        )
                      ) : (
                        <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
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
                    {columns.map((col) => {
                      const value = row[col.name];
                      let displayVal = String(value === null || value === undefined ? '-' : value);

                      if (
                        typeof value === 'string' &&
                        (col.type.toLowerCase().includes('date') || col.type.toLowerCase().includes('timestamp'))
                      ) {
                        const d = new Date(value);
                        if (!Number.isNaN(d.getTime())) displayVal = d.toLocaleString();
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
                    {loading ? 'Fetching table records...' : 'No records found matching query filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          page={page}
          totalPages={totalPages}
          totalCount={totalCount}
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

export default function DynamicTableView() {
  const params = useParams();
  const dashboardId = params.dashboardId as string;
  const tableName = params.tableName as string;

  return <DynamicTableContent key={tableName} dashboardId={dashboardId} tableName={tableName} />;
}
