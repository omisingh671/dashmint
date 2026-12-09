'use client';

import React, { useState } from 'react';
import { ChevronsLeft, ChevronsRight } from 'lucide-react';

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalCount?: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  loading?: boolean;
  compact?: boolean;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextPageSize: number) => void;
}

export default function PaginationBar({
  page,
  totalPages,
  totalCount,
  pageSize = 10,
  pageSizeOptions = [10, 15, 25, 50, 100],
  loading = false,
  compact = false,
  onPageChange,
  onPageSizeChange
}: PaginationBarProps) {
  const safeTotalPages = Math.max(1, totalPages || 1);
  const [isEditing, setIsEditing] = useState(false);
  const [draftPage, setDraftPage] = useState(String(page));

  const commitDraft = () => {
    const parsed = parseInt(draftPage.trim(), 10);
    setIsEditing(false);
    if (Number.isNaN(parsed)) return;
    const clamped = Math.min(safeTotalPages, Math.max(1, parsed));
    if (clamped !== page) {
      onPageChange(clamped);
    }
  };

  return (
    <nav
      aria-label="Table pagination"
      className={`border-t border-card-border bg-surface-subtle flex flex-wrap items-center justify-between gap-3 select-none ${
        compact ? 'px-5 py-3 text-xs' : 'px-4 sm:px-6 py-4 text-xs'
      }`}
    >
      <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-text-muted font-medium">
        {onPageSizeChange && (
          <label className="inline-flex items-center gap-1.5">
            <span>Page Size</span>
            <select
              aria-label="Page size"
              disabled={loading}
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="rounded-lg border border-card-border bg-card-bg px-2 py-1 font-bold text-text-main focus:border-accent focus:ring-2 focus:ring-focus/20 focus:outline-none disabled:opacity-60 cursor-pointer tabular-nums"
            >
              {pageSizeOptions.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        )}

        {loading && totalCount === undefined ? (
          <p role="status" className="text-text-muted">Loading rows…</p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              commitDraft();
            }}
            className="flex flex-wrap items-center gap-1.5"
          >
            <span>{compact ? 'Page' : 'Showing'}</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="Current page number"
              disabled={loading || safeTotalPages <= 1}
              value={isEditing ? draftPage : String(page)}
              onFocus={(e) => {
                setIsEditing(true);
                setDraftPage(String(page));
                e.currentTarget.select();
              }}
              onChange={(e) => {
                const digitsOnly = e.target.value.replace(/[^0-9]/g, '');
                setDraftPage(digitsOnly);
              }}
              onBlur={commitDraft}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setIsEditing(false);
                  e.currentTarget.blur();
                }
              }}
              className="w-12 text-center font-bold text-text-main bg-card-bg px-1.5 py-1 rounded-lg border border-card-border focus:border-accent focus:ring-2 focus:ring-focus/20 focus:outline-none disabled:opacity-60 tabular-nums"
            />
            <span>
              of <span className="font-bold text-text-main">{safeTotalPages}</span>
              {typeof totalCount === 'number' && !compact && (
                <span className="ml-1.5">({totalCount} total rows)</span>
              )}
            </span>
            {isEditing && draftPage !== String(page) && (
              <button
                type="submit"
                onMouseDown={(e) => e.preventDefault()}
                className="ml-1 px-2 py-1 rounded-lg bg-accent hover:bg-accent-hover text-on-accent text-[11px] font-bold cursor-pointer"
              >
                Go
              </button>
            )}
          </form>
        )}
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2">
        {!compact && (
          <button
            type="button"
            onClick={() => onPageChange(1)}
            disabled={page <= 1 || loading}
            aria-label="First page"
            title="First page"
            className="rounded-xl bg-card-bg border border-card-border p-2 sm:p-2.5 text-text-muted hover:text-text-main hover:border-line-strong disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-all shadow-xs"
          >
            <ChevronsLeft className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page <= 1 || loading}
          className={`bg-card-bg border border-card-border font-bold text-text-muted hover:text-text-main hover:border-line-strong disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-all active:scale-95 shadow-xs ${
            compact ? 'rounded-lg px-3 py-1.5' : 'rounded-xl px-3.5 sm:px-4 py-2 sm:py-2.5'
          }`}
        >
          Prev
        </button>
        <button
          type="button"
          onClick={() => onPageChange(Math.min(safeTotalPages, page + 1))}
          disabled={page >= safeTotalPages || loading}
          className={`bg-card-bg border border-card-border font-bold text-text-muted hover:text-text-main hover:border-line-strong disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-all active:scale-95 shadow-xs ${
            compact ? 'rounded-lg px-3 py-1.5' : 'rounded-xl px-3.5 sm:px-4 py-2 sm:py-2.5'
          }`}
        >
          Next
        </button>
        {!compact && (
          <button
            type="button"
            onClick={() => onPageChange(safeTotalPages)}
            disabled={page >= safeTotalPages || loading}
            aria-label="Last page"
            title="Last page"
            className="rounded-xl bg-card-bg border border-card-border p-2 sm:p-2.5 text-text-muted hover:text-text-main hover:border-line-strong disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-all shadow-xs"
          >
            <ChevronsRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </nav>
  );
}
