'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SqlParameter } from '@/lib/biTypes';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  ExternalLink,
  Loader2,
  Pin,
  Play,
  Save,
  ShieldCheck,
  Table as TableIcon
} from 'lucide-react';
import api from '@/lib/api';
import { SchemaModelMeta, getApiErrorMessage } from '@/lib/types';
import TableCellValue from '@/components/TableCellValue';
import { PinSourceSql } from './PinToDashboardModal';
import { parseSqlParameterDraft } from '@/lib/sqlParameterDraft';
import { useDashboardConfig } from '../DashboardConfigContext';

interface SqlPreviewResult {
  columns: Array<{ name: string; displayName: string; type: string }>;
  data: Record<string, unknown>[];
  totalCount: number;
}

interface CustomSqlStudioProps {
  dashboardId: string;
  models: SchemaModelMeta[];
  editingReportId?: string;
  initialName?: string;
  initialDescription?: string;
  initialSql?: string;
  baselineName?: string;
  baselineDescription?: string;
  baselineSql?: string;
  initialParameters?: string;
  baselineParameters?: string;
  initialTemplateRevisionId?: string;
  baselineTemplateRevisionId?: string;
  onDraftChange?: (draft: { name: string; description: string; sql: string; parameters: string; templateRevisionId: string; isDirty: boolean }) => void;
  onSaved: (message: string) => void;
  onRequestPin: (source: PinSourceSql) => void;
  onCancel: () => void;
}

interface SqlTemplateRevision {
  id: string;
  name: string;
  revision: number;
  statement: string;
  parameters: SqlParameter[];
}

export default function CustomSqlStudio({
  dashboardId,
  models,
  editingReportId,
  initialName = '',
  initialDescription = '',
  initialSql = '',
  baselineName,
  baselineDescription,
  baselineSql,
  initialParameters = '[]',
  baselineParameters = '[]',
  initialTemplateRevisionId = '',
  baselineTemplateRevisionId = '',
  onDraftChange,
  onSaved,
  onRequestPin,
  onCancel
}: CustomSqlStudioProps) {
  const { dashboard } = useDashboardConfig();
  const dataSourceId = dashboard?.dataSource?.id;
  const restrictedSqlMissing = dashboard?.dataSource?.restrictedSqlConfigured === false;
  const visibleModels = useMemo(() => models.filter(m => m.isVisible), [models]);
  const defaultModel = visibleModels[0];
  const defaultSql = defaultModel ? `SELECT * FROM \`${defaultModel.name}\` LIMIT 25` : 'SELECT 1 AS value';

  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [sql, setSql] = useState(initialSql || defaultSql);
  const [parameters, setParameters] = useState(initialParameters);
  const [templateRevisionId, setTemplateRevisionId] = useState(initialTemplateRevisionId);
  const [templateSelection, setTemplateSelection] = useState('');
  const latestDraft = useRef({ sql, parameters, templateRevisionId });
  const editorId = useId();
  const [showSchemaRef, setShowSchemaRef] = useState(false);
  const [tableSearch, setTableSearch] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const cache = useQueryClient();
  const templateListKey = ['sql-template-revisions', dashboardId];
  const templatesUrl = `/analytics-model/${dashboardId}/sql-templates`;
  const templates = useQuery({
    queryKey: templateListKey,
    queryFn: ({ signal }) => api.get<SqlTemplateRevision[]>(templatesUrl, { signal }).then(response => response.data),
    retry: false
  });
  const selectedTemplate = templates.data?.find(item => item.id === templateSelection);
  const pinnedTemplate = templates.data?.find(item => item.id === templateRevisionId);
  const applyTemplateDraft = (revision?: SqlTemplateRevision) => {
    const draft = revision ? {
      sql: revision.statement, parameters: JSON.stringify(revision.parameters, null, 2), templateRevisionId: revision.id
    } : { ...latestDraft.current, templateRevisionId: '' };
    latestDraft.current = draft;
    setSql(draft.sql);
    setParameters(draft.parameters);
    setTemplateRevisionId(draft.templateRevisionId);
    setErrorMsg('');
  };
  const publishTemplate = useMutation({
    mutationFn: async (draft: typeof latestDraft.current) => api.post<SqlTemplateRevision>(templatesUrl, {
      name: name.trim(), statement: draft.sql, sqlParameters: parseSqlParameterDraft(draft.parameters)
    }).then(response => response.data),
    onSuccess: (revision, submitted) => {
      if (latestDraft.current === submitted) applyTemplateDraft(revision);
      void cache.invalidateQueries({ queryKey: templateListKey });
    },
    onError: error => setErrorMsg(getApiErrorMessage(error, 'Could not publish the SQL template revision.'))
  });
  const editSql = (value: string) => {
    if (templateRevisionId) return;
    latestDraft.current = { ...latestDraft.current, sql: value };
    setSql(value);
    setErrorMsg('');
  };

  const isDirty =
    name !== (baselineName ?? initialName) ||
    description !== (baselineDescription ?? initialDescription) ||
    sql !== (baselineSql ?? defaultSql) || parameters !== baselineParameters || templateRevisionId !== baselineTemplateRevisionId;

  useEffect(() => {
    onDraftChange?.({ name, description, sql, parameters, templateRevisionId, isDirty });
  }, [name, description, sql, parameters, templateRevisionId, isDirty, onDraftChange]);

  const starterSnippets = useMemo(() => {
    if (!defaultModel) return [];
    const dimCol = defaultModel.fields.find(
      f => f.isVisible && f.semanticRole === 'dimension' && !f.isPrimaryKey
    );
    const numCol = defaultModel.fields.find(
      f => f.isVisible && f.semanticRole === 'metric' && !f.isPrimaryKey
    );
    const list: Array<{ label: string; sql: string; suggestedName: string }> = [
      {
        label: `KPI: Total ${defaultModel.displayName}`,
        sql: `SELECT COUNT(*) AS total_count FROM \`${defaultModel.name}\``,
        suggestedName: `Total ${defaultModel.displayName}`
      },
      {
        label: `Recent 25 ${defaultModel.displayName}`,
        sql: `SELECT * FROM \`${defaultModel.name}\` LIMIT 25`,
        suggestedName: `Recent ${defaultModel.displayName}`
      }
    ];
    if (numCol) {
      list.push({
        label: `KPI: Sum of ${numCol.displayName}`,
        sql: `SELECT ROUND(COALESCE(SUM(\`${numCol.name}\`), 0), 2) AS total_value FROM \`${defaultModel.name}\``,
        suggestedName: `Total ${numCol.displayName}`
      });
    } else if (dimCol) {
      list.push({
        label: `Count by ${dimCol.displayName}`,
        sql: `SELECT \`${dimCol.name}\` AS category, COUNT(*) AS record_count\nFROM \`${defaultModel.name}\`\nGROUP BY \`${dimCol.name}\`\nORDER BY record_count DESC`,
        suggestedName: `${defaultModel.displayName} by ${dimCol.displayName}`
      });
    }
    return list;
  }, [defaultModel]);

  const filteredModels = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return visibleModels.slice(0, 20);
    return visibleModels
      .filter(
        m =>
          m.name.toLowerCase().includes(q) ||
          m.displayName.toLowerCase().includes(q) ||
          m.fields.some(f => f.name.toLowerCase().includes(q))
      )
      .slice(0, 20);
  }, [visibleModels, tableSearch]);

  const runPreviewMutation = useMutation({
    mutationFn: async (draft: typeof latestDraft.current) =>
      api
        .post<SqlPreviewResult>('/reports/sql-preview', {
          dashboardId, sql: draft.sql, sqlParameters: parseSqlParameterDraft(draft.parameters),
          sqlTemplateRevisionId: draft.templateRevisionId || undefined, limit: 20
        })
        .then(r => r.data)
  });
  const matchesCurrent = runPreviewMutation.variables?.sql === sql && runPreviewMutation.variables.parameters === parameters &&
    runPreviewMutation.variables.templateRevisionId === templateRevisionId;
  const previewResult = matchesCurrent ? runPreviewMutation.data : undefined;
  const previewError = matchesCurrent && runPreviewMutation.isError
    ? getApiErrorMessage(runPreviewMutation.error, 'Query could not be executed') : '';

  const saveReportMutation = useMutation({
    mutationFn: async () => {
      const cleanName = name.trim() || 'Custom SQL Report';
      const draft = latestDraft.current;
      const result = previewResult ?? await runPreviewMutation.mutateAsync(draft);
      if (latestDraft.current !== draft) {
        throw new Error('The SQL draft changed during preview. Save the updated draft again.');
      }
      const sqlParameters = parseSqlParameterDraft(parameters);
      const colsJson = result.columns.map(c => ({
        table: 'custom_sql',
        field: c.name,
        alias: c.displayName,
        function: 'NONE'
      }));
      const payload = {
        dashboardId,
        name: cleanName,
        description: description.trim() || 'Custom read-only SQL report',
        baseTable: 'custom_sql',
        customSql: sql,
        columnsJson: JSON.stringify(colsJson),
        joinsJson: '[]',
        filtersJson: sqlParameters.length || templateRevisionId ? { sqlParameters, sqlTemplateRevisionId: templateRevisionId || undefined } : []
      };
      if (editingReportId) {
        return api.put(`/reports/${editingReportId}`, payload);
      }
      return api.post('/reports', payload);
    },
    onSuccess: () => {
      setErrorMsg('');
      onSaved(editingReportId ? 'Updated custom SQL report' : 'Saved custom SQL report');
    },
    onError: (err: unknown) => {
      setErrorMsg(getApiErrorMessage(err, 'Failed to save custom SQL report'));
    }
  });

  const handlePinClick = async () => {
    setErrorMsg('');
    try {
      // Ensure we run preview once first if user hasn't tested yet so column metadata is exact
      const draft = latestDraft.current;
      let result = previewResult;
      if (!result) {
        result = await runPreviewMutation.mutateAsync(draft);
      }
      if (latestDraft.current !== draft) return;
      onRequestPin({
        kind: 'sql',
        title: name.trim() || 'Custom Metric',
        sql,
        sqlParameters: parseSqlParameterDraft(parameters),
        sqlTemplateRevisionId: templateRevisionId || undefined,
        columns: result.columns
      });
    } catch {
      // runPreviewMutation handles displaying errorMsg
    }
  };

  return (
    <div className="bg-card-bg border border-card-border rounded-2xl p-5 sm:p-6.5 shadow-sm space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-card-border pb-4">
        <div>
          <h3 className="text-base font-black text-text-main flex items-center gap-2">
            <Database className="h-4 w-4 text-accent" />
            {editingReportId ? 'Edit SQL report' : 'Build a report with SQL'}
          </h3>
          <p className="text-xs text-text-muted mt-0.5">
            Write a read-only query, preview its results, then save it as a report or pin it to a dashboard page.
            Filter money totals to one currency or return separate totals with the currency code.
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-success-soft border border-success-line text-[11px] font-bold text-success-ink shrink-0 self-start">
          <ShieldCheck className="h-3.5 w-3.5 text-success" />
          Read-only SQL
        </span>
      </div>

      {restrictedSqlMissing && (
        <div className="rounded-xl border border-warning-line bg-warning-soft p-3.5 text-xs text-warning-ink flex flex-wrap items-center justify-between gap-3">
          <span>
            <strong className="font-bold">Restricted SQL connection not configured yet.</strong>{' '}
            Custom SQL queries require a separate read-only MySQL account scoped to approved reporting views.
          </span>
          {dataSourceId && (
            <Link
              href={`/super-admin/data-sources/${dataSourceId}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-warning-line bg-card-bg px-3 py-1.5 font-bold text-warning-ink hover:bg-surface-subtle shrink-0"
            >
              Configure Restricted SQL <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3 text-sm">
        <div>
          <label htmlFor={`${editorId}-template`} className="block font-semibold">SQL template revision</label>
          <select id={`${editorId}-template`} name="sqlTemplateRevision" value={templateSelection}
            onChange={event => setTemplateSelection(event.target.value)} className="mt-1 max-w-56 rounded-lg border border-card-border bg-card-bg px-2 py-1.5">
            <option value="">Choose a revision</option>
            {templates.data?.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
          </select>
        </div>
        <button type="button" disabled={!selectedTemplate} onClick={() => applyTemplateDraft(selectedTemplate)}
          className="rounded-lg border border-card-border px-3 py-1.5 font-semibold disabled:opacity-50">Load revision</button>
        <button type="button" disabled={Boolean(templateRevisionId) || !name.trim() || !previewResult || publishTemplate.isPending}
          onClick={() => publishTemplate.mutate(latestDraft.current)}
          className="rounded-lg border border-card-border px-3 py-1.5 font-semibold disabled:opacity-50">Publish draft as revision</button>
        {templateRevisionId && <p className="basis-full text-xs text-text-muted">
          Pinned to {pinnedTemplate ? `${pinnedTemplate.name} · v${pinnedTemplate.revision}` : 'a saved SQL revision'}.
          {' '}<button type="button" className="underline" onClick={() => applyTemplateDraft()}>Detach to edit a draft</button>
        </p>}
        {templates.isError && <p role="status" className="basis-full text-xs text-text-muted">Template catalog unavailable. Check the local schema.</p>}
      </div>

      {/* Step 1: Name & Optional Schema Helper Toggle */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="sql-report-name" className="block text-xs font-bold text-text-muted mb-1.5">
            Report name
          </label>
          <input
            type="text"
            id="sql-report-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Monthly Completed Revenue"
            className="w-full rounded-xl border border-card-border px-3.5 py-2 text-sm text-text-main bg-card-bg"
          />
        </div>
        <div>
          <label htmlFor="sql-report-description" className="block text-xs font-bold text-text-muted mb-1.5">
            Description (optional)
          </label>
          <input
            type="text"
            id="sql-report-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What metric or report does this answer?"
            className="w-full rounded-xl border border-card-border px-3.5 py-2 text-sm text-text-main bg-card-bg"
          />
        </div>
      </div>

      {/* Step 2: SQL Editor + Starter Chips + Collapsible Schema Helper */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted mr-1">
              Starter Queries:
            </span>
            {starterSnippets.map((snip) => (
              <button
                key={snip.label}
                type="button"
                onClick={() => {
                  editSql(snip.sql);
                  if (!name.trim()) setName(snip.suggestedName);
                  setErrorMsg('');
                }}
                className="px-2.5 py-1 rounded-lg bg-surface-hover hover:bg-accent-soft border border-card-border hover:border-accent-line text-[11px] font-semibold text-text-muted hover:text-accent-ink cursor-pointer transition-colors"
              >
                {snip.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowSchemaRef(prev => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-card-bg hover:bg-surface-subtle border border-card-border text-[11px] font-bold text-text-main cursor-pointer"
          >
            <TableIcon className="h-3.5 w-3.5 text-accent" />
            {showSchemaRef ? 'Hide Tables' : `Browse Tables (${visibleModels.length})`}
          </button>
        </div>

        {showSchemaRef && (
          <div className="p-3.5 rounded-xl bg-surface-subtle border border-card-border space-y-2.5">
            <input
              type="text"
              value={tableSearch}
              onChange={(e) => setTableSearch(e.target.value)}
              placeholder="Filter tables or columns by name (click any table/column to insert)..."
              className="w-full rounded-lg border border-card-border bg-card-bg px-3 py-1.5 text-xs"
            />
            <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {filteredModels.map(m => (
                <div key={m.id} className="bg-card-bg border border-card-border rounded-lg p-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => editSql(`${sql}${sql.endsWith(' ') || !sql ? '' : ' '}\`${m.name}\``)}
                    className="font-mono text-[11px] font-bold text-accent-ink hover:underline cursor-pointer text-left block truncate w-full"
                    title={`Insert table ${m.name}`}
                  >
                    {m.name}
                  </button>
                  <div className="flex flex-wrap gap-1">
                    {m.fields.filter(f => f.isVisible).slice(0, 6).map(f => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => editSql(`${sql}${sql.endsWith(' ') || !sql ? '' : ' '}\`${f.name}\``)}
                        className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-surface-hover hover:bg-accent-soft text-text-main cursor-pointer"
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <textarea
          id={editorId}
          aria-label="SQL statement"
          aria-describedby={`${editorId}-status`}
          value={sql}
          readOnly={Boolean(templateRevisionId)}
          onChange={(e) => editSql(e.target.value)}
          rows={5}
          spellCheck={false}
          placeholder="SELECT COUNT(*) AS total_orders FROM orders WHERE status = 'DELIVERED'"
          className="w-full rounded-xl border border-card-border bg-inverse text-success-bright font-mono text-xs sm:text-sm p-4 leading-relaxed focus:outline-none focus:ring-2 focus:ring-focus/40"
        />
      </div>

      <details className="text-sm" open={parameters.trim() !== '[]' ? true : undefined}>
        <summary className="cursor-pointer font-semibold">Typed SQL parameters</summary>
        <label htmlFor={`${editorId}-parameters`} className="mt-2 block">Parameter declarations</label>
        <p id={`${editorId}-parameter-help`} className="text-xs text-text-muted">
          Place a named value such as <code>:status</code> in the SQL. Declare each name, type, and stored value in the array.
          Use strings for dates and exact numbers. Types are text, date, integer, decimal, and boolean.
        </p>
        <textarea id={`${editorId}-parameters`} name="sqlParameters" rows={3} spellCheck={false}
          readOnly={Boolean(templateRevisionId)}
          aria-describedby={`${editorId}-parameter-help`}
          placeholder={'[{"name":"status","type":"text","defaultValue":"PAID"}]'}
          className="mt-1 w-full rounded-lg border border-card-border bg-card-bg p-2 font-mono text-xs"
          value={parameters} onChange={event => {
            latestDraft.current = { ...latestDraft.current, parameters: event.target.value };
            setParameters(event.target.value);
            setErrorMsg('');
          }} />
      </details>

      {/* Inline error */}
      {(errorMsg || previewError) && (
        <div role="alert" className="p-3.5 rounded-xl bg-danger-soft border border-danger-line text-xs text-danger-ink flex items-start gap-2">
          <AlertCircle className="h-4 w-4 text-danger shrink-0 mt-0.5" />
          <span className="font-medium">{errorMsg || previewError}</span>
        </div>
      )}
      <p id={`${editorId}-status`} role="status" className="text-xs text-text-muted">
        {previewResult ? 'Query ran for this draft.' : 'Run a preview to check the current query and its output columns.'}
      </p>

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <button
          type="button"
          disabled={runPreviewMutation.isPending || !sql.trim()}
          onClick={() => { setErrorMsg(''); runPreviewMutation.mutate(latestDraft.current); }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-inverse hover:bg-inverse-hover text-on-inverse text-xs font-bold shadow-xs cursor-pointer disabled:opacity-50"
        >
          {runPreviewMutation.isPending ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Running SELECT...
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5 text-success" />
              Run Preview
            </>
          )}
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl bg-card-bg border border-card-border text-xs font-bold text-text-muted hover:text-text-main cursor-pointer"
          >
            Discard draft
          </button>

          <button
            type="button"
            disabled={saveReportMutation.isPending || runPreviewMutation.isPending || !name.trim() || !sql.trim()}
            onClick={() => saveReportMutation.mutate()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-card-bg hover:bg-accent-soft border border-accent-line text-accent-ink text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saveReportMutation.isPending ? 'Saving...' : editingReportId ? 'Update Report' : 'Save as Report'}
          </button>

          <button
            type="button"
            disabled={runPreviewMutation.isPending || !sql.trim()}
            onClick={handlePinClick}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-on-accent text-xs font-bold shadow-sm cursor-pointer disabled:opacity-50"
          >
            <Pin className="h-3.5 w-3.5" />
            Pin as KPI / Chart
          </button>
        </div>
      </div>

      {/* Live Preview Table */}
      {previewResult && (
        <div className="border border-card-border rounded-2xl overflow-hidden bg-surface-subtle/40">
          <div className="px-4 py-2.5 bg-success-soft/70 border-b border-success-line flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-success-ink">
              <CheckCircle2 className="h-4 w-4 text-success" />
              Query Result Preview
            </span>
            <span className="text-[11px] font-semibold text-success-ink">
              Showing {previewResult.data.length} of {previewResult.totalCount} row(s)
            </span>
          </div>

          {previewResult.data.length === 0 ? (
            <div className="p-8 text-center text-xs text-text-muted">
              Query succeeded cleanly and returned 0 rows.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72">
              <table className="min-w-full divide-y divide-card-border text-xs bg-card-bg">
                <thead className="bg-surface-subtle">
                  <tr>
                    {previewResult.columns.map(col => (
                      <th
                        key={col.name}
                        className="px-4 py-2.5 text-left text-[10px] font-extrabold uppercase tracking-wider text-text-muted whitespace-nowrap"
                      >
                        {col.displayName}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border">
                  {previewResult.data.map((row, idx) => (
                    <tr key={idx} className="hover:bg-surface-subtle">
                      {previewResult.columns.map(col => (
                        <td key={col.name} className="px-4 py-2.5 whitespace-nowrap text-text-main font-medium">
                          <TableCellValue
                            value={row[col.name] == null ? '-' : String(row[col.name])}
                            columnLabel={col.displayName}
                            maxLength={40}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
