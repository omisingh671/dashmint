'use client';

import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Download, RefreshCw, RotateCcw, ScrollText, Search } from 'lucide-react';
import api, { API_BASE_URL } from '@/lib/api';
import type { AuditLogsResponse } from '@/lib/types';
import PaginationBar from '@/components/PaginationBar';

export default function SuperAdminAuditLogsPage() {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const headingId = useId();
  const actionSelectId = useId();
  const searchInputId = useId();
  const fromInputId = useId();
  const toInputId = useId();

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  const { data, isLoading, isFetching, refetch } = useQuery<AuditLogsResponse>({
    queryKey: ['audit-logs', 'full', page, pageSize, debouncedSearch, actionFilter, fromDate, toDate],
    queryFn: () =>
      api
        .get<AuditLogsResponse>('/audit-logs', {
          params: {
            page,
            limit: pageSize,
            search: debouncedSearch || undefined,
            action: actionFilter !== 'ALL' ? actionFilter : undefined,
            from: fromDate || undefined,
            to: toDate || undefined
          }
        })
        .then(res => res.data)
  });

  const handleResetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setActionFilter('ALL');
    setFromDate('');
    setToDate('');
    setPage(1);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const qs = new URLSearchParams({ csvFormat: 'spreadsheet' });
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (actionFilter !== 'ALL') qs.set('action', actionFilter);
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);

      const res = await fetch(`${API_BASE_URL}/audit-logs/export?${qs.toString()}`, {
        credentials: 'include'
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'dashmint_audit_logs.csv';
      link.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  const hasFilters = Boolean(search || actionFilter !== 'ALL' || fromDate || toDate);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-accent-soft text-accent">
            <ScrollText aria-hidden="true" className="size-5" />
          </div>
          <div>
            <h1 id={headingId} className="text-2xl font-bold tracking-tight text-text-main">
              Audit Logs
            </h1>
            <p className="mt-0.5 text-sm text-text-muted">
              Full security and governance trail across authentication, schema edits, dashboards, and exports.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="inline-flex items-center gap-1.5 rounded-xl border border-card-border bg-card-bg px-3.5 py-2 text-xs font-bold text-text-main hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" className={`size-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-on-accent shadow-sm hover:bg-accent-hover disabled:opacity-50"
          >
            <Download aria-hidden="true" className="size-3.5" />
            {exporting ? 'Exporting...' : 'Export Filtered CSV'}
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-card-border bg-card-bg shadow-sm">
        <search className="border-b border-card-border bg-surface-subtle p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-4">
              <label htmlFor={searchInputId} className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-text-muted">
                Search actor, details, or IP
              </label>
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-muted" />
                <input
                  id={searchInputId}
                  type="search"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="Email, dashboard ID, IP address..."
                  className="block w-full rounded-xl border border-card-border bg-card-bg py-2 pr-3 pl-9 text-xs text-text-main placeholder:text-text-muted"
                />
              </div>
            </div>

            <div className="lg:col-span-3">
              <label htmlFor={actionSelectId} className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-text-muted">
                Action
              </label>
              <select
                id={actionSelectId}
                value={actionFilter}
                onChange={e => {
                  setActionFilter(e.target.value);
                  setPage(1);
                }}
                className="block w-full rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-semibold text-text-main"
              >
                <option value="ALL">All Actions</option>
                {(data?.actions || []).map(action => (
                  <option key={action} value={action}>
                    {action}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label htmlFor={fromInputId} className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-text-muted">
                From Date
              </label>
              <input
                id={fromInputId}
                type="date"
                value={fromDate}
                onChange={e => {
                  setFromDate(e.target.value);
                  setPage(1);
                }}
                className="block w-full rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs text-text-main"
              />
            </div>

            <div className="lg:col-span-2">
              <label htmlFor={toInputId} className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-text-muted">
                To Date
              </label>
              <input
                id={toInputId}
                type="date"
                value={toDate}
                onChange={e => {
                  setToDate(e.target.value);
                  setPage(1);
                }}
                className="block w-full rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs text-text-main"
              />
            </div>

            <div className="lg:col-span-1 lg:flex lg:justify-end">
              <button
                type="button"
                disabled={!hasFilters}
                onClick={handleResetFilters}
                title="Reset filters"
                className="inline-flex w-full items-center justify-center gap-1 rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-semibold text-text-main hover:bg-surface-hover disabled:opacity-40 lg:w-auto"
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
                Reset
              </button>
            </div>
          </div>
        </search>

        <div tabIndex={0} role="region" aria-labelledby={headingId} className="max-h-[68dvh] overflow-auto">
          {isLoading ? (
            <div role="status" className="flex items-center justify-center gap-2 p-10 text-xs text-text-muted">
              <RefreshCw aria-hidden="true" className="size-4 animate-spin" />
              Loading audit events...
            </div>
          ) : data?.data && data.data.length > 0 ? (
            <table className="min-w-full border-separate border-spacing-0 text-left">
              <thead className="sticky top-0 z-10 bg-surface-subtle">
                <tr>
                  <th scope="col" className="border-b border-card-border px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    Timestamp
                  </th>
                  <th scope="col" className="border-b border-card-border px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    Action
                  </th>
                  <th scope="col" className="border-b border-card-border px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    Actor
                  </th>
                  <th scope="col" className="border-b border-card-border px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    IP Address
                  </th>
                  <th scope="col" className="border-b border-card-border px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    Details
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border bg-card-bg">
                {data.data.map(log => {
                  const isExpanded = expandedId === log.id;
                  return (
                    <tr key={log.id} className="align-top hover:bg-surface-subtle">
                      <td className="border-b border-card-border px-4 py-3 whitespace-nowrap font-mono text-xs text-text-muted">
                        <time dateTime={log.createdAt}>
                          {new Date(log.createdAt).toLocaleString()}
                        </time>
                      </td>
                      <td className="border-b border-card-border px-4 py-3 whitespace-nowrap text-xs font-bold">
                        <span className="inline-flex items-center rounded-lg border border-accent-line bg-accent-soft px-2 py-0.5 text-[11px] text-accent-ink">
                          {log.action}
                        </span>
                      </td>
                      <td className="border-b border-card-border px-4 py-3 whitespace-nowrap text-xs">
                        <div className="font-semibold text-text-main">{log.user?.email || 'System'}</div>
                        {log.user?.globalRole && (
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                            {log.user.globalRole === 'SUPER_ADMIN' ? 'Super Admin' : 'Admin'}
                          </div>
                        )}
                      </td>
                      <td className="border-b border-card-border px-4 py-3 whitespace-nowrap font-mono text-xs text-text-muted">
                        {log.ipAddress || '—'}
                      </td>
                      <td className="border-b border-card-border px-4 py-3 text-xs text-text-main">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => setExpandedId(isExpanded ? null : log.id)}
                          className="flex w-full items-start gap-1.5 text-left hover:text-accent"
                        >
                          {isExpanded ? (
                            <ChevronDown aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-text-muted" />
                          ) : (
                            <ChevronRight aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-text-muted" />
                          )}
                          <span className={isExpanded ? 'whitespace-pre-wrap break-all font-medium' : 'line-clamp-1 max-w-xl font-medium'}>
                            {log.details}
                          </span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="p-10 text-center text-xs font-medium text-text-muted">
              {hasFilters ? 'No audit events match the selected filters.' : 'No audit logs captured yet.'}
            </div>
          )}
        </div>

        {data && data.totalCount > 0 && (
          <PaginationBar
            page={page}
            pageSize={pageSize}
            pageSizeOptions={[15, 25, 50, 100]}
            totalPages={Math.ceil(data.totalCount / pageSize) || 1}
            totalCount={data.totalCount}
            loading={isFetching}
            onPageChange={setPage}
            onPageSizeChange={nextSize => {
              setPageSize(nextSize);
              setPage(1);
            }}
          />
        )}
      </div>
    </div>
  );
}
