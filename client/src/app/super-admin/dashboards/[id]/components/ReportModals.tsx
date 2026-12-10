'use client';

import React, { useId, useMemo, useRef, useState } from 'react';
import { Eye, Search } from 'lucide-react';
import ReportJoinWarnings from '@/components/ReportJoinWarnings';
import TableCellValue from '@/components/TableCellValue';
import { formatDisplayName } from '@/lib/utils';
import { AdminUserSummary, getApiErrorMessage } from '@/lib/types';
import { useDialogFocus } from '@/lib/useDialogFocus';
import { ReportRecord, ReportSuggestionItem } from './reportPresetMapper';

interface AssignmentUpdateState {
  assigned: boolean;
  canExport: boolean;
  existingAssignmentId?: string;
}

interface ReportAssignmentsModalProps {
  report: ReportRecord | null;
  admins?: AdminUserSummary[];
  assignmentUpdates: Record<string, AssignmentUpdateState>;
  setAssignmentUpdates: React.Dispatch<React.SetStateAction<Record<string, AssignmentUpdateState>>>;
  onSave: () => void;
  onClose: () => void;
  isSaving: boolean;
}

export function ReportAssignmentsModal({
  report,
  admins,
  assignmentUpdates,
  setAssignmentUpdates,
  onSave,
  onClose,
  isSaving
}: ReportAssignmentsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocus(Boolean(report), onClose, dialogRef);

  if (!report) return null;

  return (
    <div className="fixed inset-0 z-100 flex items-center justify-center p-4 bg-scrim/60 backdrop-blur-xs">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="bg-card-bg border border-card-border rounded-2xl w-full max-w-lg shadow-2xl p-6.5 space-y-5 flex flex-col max-h-[85vh] focus:outline-none"
      >
        <div>
          <h3 id={titleId} className="text-base font-bold text-text-main">Delegate report assignments</h3>
          <p className="text-xs text-text-muted mt-0.5">
            Admins open &ldquo;{report.name}&rdquo; from Assigned reports. Manage dashboard access separately in Admin Users.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-card-border max-h-[45vh] pr-2">
          {admins && admins.length > 0 ? (
            admins.map((admin) => {
              const settings = assignmentUpdates[admin.id] || { assigned: false, canExport: false };
              return (
                <div key={admin.id} className="py-3 flex items-center justify-between gap-4">
                  <label className="flex items-center gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={settings.assigned}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAssignmentUpdates(prev => ({
                          ...prev,
                          [admin.id]: { ...prev[admin.id], assigned: checked }
                        }));
                      }}
                      className="h-4 w-4 rounded border-card-border text-accent focus:ring-focus cursor-pointer"
                    />
                    <span className="text-xs text-text-main font-semibold">{admin.email}</span>
                  </label>

                  {settings.assigned && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-text-muted cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={settings.canExport}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setAssignmentUpdates(prev => ({
                            ...prev,
                            [admin.id]: { ...prev[admin.id], canExport: checked }
                          }));
                        }}
                        className="h-3.5 w-3.5 rounded border-card-border text-accent focus:ring-focus cursor-pointer"
                      />
                      Allow CSV Export
                    </label>
                  )}
                </div>
              );
            })
          ) : (
            <div className="text-center py-8 text-xs text-text-muted font-medium">
              No admin accounts configured. Create admin users first.
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-card-border flex justify-end gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-text-muted hover:text-text-main border border-card-border rounded-xl bg-card-bg hover:bg-surface-subtle transition-all cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={isSaving}
            className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover px-4 py-2 text-xs font-bold text-on-accent shadow-md transition-all cursor-pointer disabled:opacity-50"
          >
            Save Assignments
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ReportPreviewPayload {
  columns?: Array<{ name: string; displayName: string }>;
  data?: Record<string, unknown>[];
  totalCount?: number;
  joinWarnings?: string[];
  pagination?: { total?: number };
}

interface ReportPreviewModalProps {
  report: ReportRecord | null;
  previewData?: ReportPreviewPayload;
  isLoading: boolean;
  error: unknown;
  onClose: () => void;
}

export function ReportPreviewModal({
  report,
  previewData,
  isLoading,
  error,
  onClose
}: ReportPreviewModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocus(Boolean(report), onClose, dialogRef);

  if (!report) return null;

  return (
    <div className="fixed inset-0 z-100 flex items-center justify-center p-4 bg-scrim/60 backdrop-blur-xs">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="bg-card-bg border border-card-border rounded-2xl w-full max-w-5xl shadow-2xl p-6.5 space-y-5 flex flex-col max-h-[85vh] focus:outline-none"
      >
        <div className="flex items-center justify-between gap-3 border-b border-card-border pb-4">
          <div className="min-w-0">
            <h3 id={titleId} className="text-base font-bold text-text-main flex items-center gap-2">
              <span className="p-1.5 bg-success-soft border border-success-line text-success-ink rounded-lg">
                <Eye className="h-4 w-4" />
              </span>
              Query Execution Preview: {report.name}
            </h3>
            <p className="text-xs text-text-muted mt-1">
              Testing query layout and verifying data retrieval logic from database tables.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-bold text-text-muted hover:text-text-main border border-card-border rounded-lg bg-card-bg hover:bg-surface-subtle transition-all cursor-pointer"
          >
            Close Preview
          </button>
        </div>

        <ReportJoinWarnings warnings={previewData?.joinWarnings} />
        <div className="flex-1 overflow-auto bg-surface-subtle border border-card-border rounded-2xl p-4.5 min-h-62.5 flex flex-col justify-center relative">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-12 gap-3 text-text-muted">
              <div className="h-7 w-7 animate-spin rounded-full border-3 border-accent border-t-transparent" />
              <span className="text-xs font-bold tracking-wide">Compiling SQL and querying database...</span>
            </div>
          ) : error ? (
            <div className="bg-danger-soft border border-danger-line text-danger-ink text-xs p-4 rounded-xl space-y-1.5 leading-relaxed self-stretch">
              <div className="font-bold">Query Execution Failed</div>
              <p className="font-mono text-[11px] bg-card-bg p-3 rounded-lg border border-danger-line select-all overflow-x-auto">
                {getApiErrorMessage(error, error instanceof Error ? error.message : 'Internal database query failure')}
              </p>
              <p className="text-[10px] text-danger font-medium">
                This error usually indicates a mismatch in base tables, join conditions, or missing schema fields.
              </p>
            </div>
          ) : previewData && (!previewData.data || previewData.data.length === 0) ? (
            <div className="text-center py-12 text-xs text-text-muted font-medium">
              Query executed successfully, but returned 0 rows matching these constraints.
            </div>
          ) : previewData ? (
            <div className="overflow-x-auto w-full h-full align-top">
              <table className="min-w-full divide-y divide-card-border text-xs text-text-main bg-card-bg border border-card-border rounded-xl overflow-hidden shadow-xs">
                <thead className="bg-surface-hover/70">
                  <tr className="text-[10px] text-text-muted font-bold uppercase tracking-wider text-left border-b border-card-border">
                    {previewData.columns?.map((col) => (
                      <th key={col.name} className="py-3 px-4 font-mono text-[10px] whitespace-nowrap">
                        <span className="text-text-main font-bold tracking-tight block normal-case font-sans text-xs mb-0.5">
                          {formatDisplayName(col.displayName)}
                        </span>
                        {col.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border font-medium">
                  {previewData.data?.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-surface-subtle/50 transition-colors">
                      {previewData.columns?.map((col) => (
                        <td key={col.name} className="py-2.5 px-4 font-mono text-[11px] whitespace-nowrap">
                          {row[col.name] !== null && row[col.name] !== undefined ? (
                            <TableCellValue
                              value={String(row[col.name])}
                              columnLabel={formatDisplayName(col.displayName)}
                              maxLength={38}
                            />
                          ) : (
                            <span className="text-text-muted italic font-sans text-[10px]">NULL</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>

        <div className="pt-4 border-t border-card-border flex items-center justify-between gap-4 shrink-0">
          <div className="text-[11px] text-text-muted font-semibold">
            {previewData && !isLoading && !error && (
              <span>
                Previewing first <span className="text-accent font-bold">{previewData.data?.length ?? 0}</span> rows
                out of{' '}
                <span className="text-accent font-bold">
                  {previewData.totalCount ?? previewData.pagination?.total ?? 0}
                </span>{' '}
                total matching records.
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-xl bg-inverse hover:bg-inverse-hover px-5 py-2 text-xs font-bold text-on-inverse shadow-md transition-all cursor-pointer"
          >
            Close Preview
          </button>
        </div>
      </div>
    </div>
  );
}

interface ReportSuggestionsModalProps {
  isOpen: boolean;
  suggestions?: ReportSuggestionItem[];
  isLoading: boolean;
  onApply: (sug: ReportSuggestionItem) => void;
  onClose: () => void;
}

export function ReportSuggestionsModal({
  isOpen,
  suggestions,
  isLoading,
  onApply,
  onClose
}: ReportSuggestionsModalProps) {
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'joined' | 'agg' | 'list'>('all');
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocus(isOpen, onClose, dialogRef);

  const filteredSuggestions = useMemo(() => {
    const list = suggestions || [];
    const q = search.trim().toLowerCase();
    return list.filter((sug) => {
      const isJoined = sug.joins.length > 0;
      const isAgg = sug.columns.some(c => c.function && c.function !== 'NONE');
      if (kindFilter === 'joined' && !isJoined) return false;
      if (kindFilter === 'agg' && (isJoined || !isAgg)) return false;
      if (kindFilter === 'list' && (isJoined || isAgg)) return false;
      if (!q) return true;
      return (
        sug.name.toLowerCase().includes(q) ||
        sug.baseTable.toLowerCase().includes(q) ||
        sug.description.toLowerCase().includes(q)
      );
    });
  }, [suggestions, search, kindFilter]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-100 flex items-center justify-center p-4 bg-scrim/60 backdrop-blur-xs">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="bg-card-bg border border-card-border rounded-2xl w-full max-w-4xl shadow-2xl p-6.5 space-y-4 flex flex-col max-h-[85vh] focus:outline-none"
      >
        <div className="flex items-center justify-between gap-3 border-b border-card-border pb-4">
          <div>
            <h3 id={titleId} className="text-base font-bold text-text-main">Auto-Suggested Reports</h3>
            <p className="text-xs text-text-muted mt-1">
              Curated joined, summary, and overview reports ranked across your tables.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-bold text-text-muted hover:text-text-main border border-card-border rounded-lg bg-card-bg hover:bg-surface-subtle transition-all cursor-pointer"
          >
            Close
          </button>
        </div>

        {!isLoading && suggestions && suggestions.length > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1">
              <Search className="h-3.5 w-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by table or report name..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-card-border text-xs bg-card-bg"
              />
            </div>
            <div className="flex items-center gap-1 bg-surface-hover p-0.5 rounded-xl border border-card-border shrink-0">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'joined', label: 'Joined' },
                  { id: 'agg', label: 'Summary' },
                  { id: 'list', label: 'List' }
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setKindFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                    kindFilter === tab.id ? 'bg-card-bg text-accent shadow-xs' : 'text-text-muted hover:text-text-main'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto min-h-62.5 pr-2">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-16 gap-3 text-text-muted">
              <div className="h-7 w-7 animate-spin rounded-full border-3 border-accent border-t-transparent" />
              <span className="text-xs font-bold tracking-wide">Analyzing tables and generating blueprints...</span>
            </div>
          ) : filteredSuggestions.length === 0 ? (
            <div className="text-center py-16 text-xs text-text-muted font-medium">
              No report suggestions match your search/filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredSuggestions.map((sug) => {
                const isJoined = sug.joins.length > 0;
                const isAgg = sug.columns.some(c => c.function && c.function !== 'NONE');
                const typeBadgeColor = isJoined
                  ? 'bg-info-soft text-info-ink border-info-line'
                  : isAgg
                    ? 'bg-accent-soft text-accent-ink border-accent-line'
                    : 'bg-success-soft text-success-ink border-success-line';
                const typeLabel = isJoined ? 'Joined Detail' : isAgg ? 'Aggregate Summary' : 'Detailed List';

                return (
                  <div
                    key={sug.id}
                    className="group border border-card-border hover:border-accent-line rounded-2xl p-5 bg-surface-subtle/50 hover:bg-card-bg transition-all flex flex-col justify-between shadow-xs"
                  >
                    <div className="space-y-2.5">
                      <div className="flex justify-between items-start gap-3.5">
                        <h4 className="text-xs font-black text-text-main leading-tight">{sug.name}</h4>
                        <span className={`text-[9px] font-bold border px-1.5 py-0.5 rounded-md uppercase tracking-wider shrink-0 ${typeBadgeColor}`}>
                          {typeLabel}
                        </span>
                      </div>
                      <p className="text-[11px] text-text-muted leading-relaxed font-semibold">{sug.description}</p>
                      <div className="flex flex-wrap gap-2 text-[10px] font-mono text-text-muted pt-1">
                        <span className="bg-surface-hover border border-card-border px-2 py-0.5 rounded">Base: {sug.baseTable}</span>
                        {sug.joins.length > 0 && (
                          <span className="bg-info-soft border border-info-line text-info-ink px-2 py-0.5 rounded">
                            Joins: {sug.joins.length}
                          </span>
                        )}
                        <span className="bg-surface-hover border border-card-border px-2 py-0.5 rounded">Cols: {sug.columns.length}</span>
                      </div>
                    </div>
                    <div className="pt-4 flex justify-end">
                      <button
                        type="button"
                        onClick={() => onApply(sug)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-accent-ink bg-accent-soft border border-accent-line group-hover:bg-accent group-hover:text-on-accent group-hover:border-transparent rounded-xl transition-all duration-200 cursor-pointer shadow-sm"
                      >
                        Load Suggestion
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-card-border flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 text-xs font-bold text-text-muted hover:text-text-main border border-card-border rounded-xl bg-card-bg hover:bg-surface-subtle transition-all cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
