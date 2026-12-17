'use client';

import React, { useId, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Pin, Sparkles, X } from 'lucide-react';
import api from '@/lib/api';
import { DashboardPageModel, type SqlParameter, WidgetQueryConfig, WidgetType } from '@/lib/biTypes';
import { parseSqlParameterDraft, storedSqlParameterDraft, storedSqlTemplateRevisionId } from '@/lib/sqlParameterDraft';
import { getApiErrorMessage } from '@/lib/types';
import { ReportColumnItem, ReportFilterItem, ReportJoinItem, ReportRecord } from './reportPresetMapper';

export interface PinSourceSql {
  kind: 'sql';
  title: string;
  sql: string;
  sqlParameters?: SqlParameter[];
  sqlTemplateRevisionId?: string;
  columns: Array<{ name: string; displayName: string; type?: string }>;
}

export interface PinSourceReport {
  kind: 'report';
  report: ReportRecord;
}

export type PinSource = PinSourceSql | PinSourceReport;

interface PinToDashboardModalProps {
  isOpen: boolean;
  dashboardId: string;
  source: PinSource | null;
  onClose: () => void;
  onPinned: (pageName: string) => void;
}

export default function PinToDashboardModal({
  isOpen,
  dashboardId,
  source,
  onClose,
  onPinned
}: PinToDashboardModalProps) {
  const queryClient = useQueryClient();

  const { data: pages, isLoading: loadingPages } = useQuery<DashboardPageModel[]>({
    queryKey: ['dashboard-pages', dashboardId],
    queryFn: () => api.get<DashboardPageModel[]>(`/pages/dashboard/${dashboardId}`).then(r => r.data),
    enabled: isOpen
  });

  const derivedColumns = useMemo(() => {
    if (!source) return [] as Array<{ key: string; label: string; isNumeric: boolean; table?: string; field?: string; fn?: string }>;
    if (source.kind === 'sql') {
      return source.columns.map(c => ({
        key: c.name,
        label: c.displayName || c.name,
        isNumeric: c.type === 'decimal' || c.type === 'int' || c.type === 'number'
      }));
    }
    const cols = JSON.parse(source.report.columnsJson || '[]') as ReportColumnItem[];
    return cols.map(c => ({
      key: source.report.customSql ? c.field : `${c.table}.${c.field}`,
      label: c.alias || (source.report.customSql ? c.field : `${c.table}.${c.field}`),
      isNumeric: ['SUM', 'COUNT', 'AVG', 'MIN', 'MAX'].includes(c.function || ''),
      table: c.table,
      field: c.field,
      fn: c.function || 'NONE'
    }));
  }, [source]);

  const defaultTitle = source?.kind === 'sql' ? source.title : source?.report.name || 'Custom KPI';
  const [title, setTitle] = useState(defaultTitle);
  const [selectedPageId, setSelectedPageId] = useState('');
  const [widgetType, setWidgetType] = useState<WidgetType>('kpi');
  const [valueColumn, setValueColumn] = useState('');
  const [labelColumn, setLabelColumn] = useState('');
  const [format, setFormat] = useState<'default' | 'number' | 'currency' | 'percent'>('number');
  const [currencyCode, setCurrencyCode] = useState('');
  const [colSpan, setColSpan] = useState<number>(3);
  const [alsoSaveReport, setAlsoSaveReport] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const valueColumnId = useId();
  const requiresValueAlias = widgetType === 'kpi' && (source?.kind === 'sql' || !!source?.report.customSql);
  const effectivePageId = selectedPageId || pages?.[0]?.id || '';
  const effectiveValueCol = requiresValueAlias
    ? valueColumn
    : valueColumn || derivedColumns.find(c => c.isNumeric)?.key || derivedColumns[0]?.key || '';
  const effectiveLabelCol =
    labelColumn || derivedColumns.find(c => !c.isNumeric)?.key || derivedColumns[0]?.key || '';

  const pinMutation = useMutation({
    mutationFn: async () => {
      if (!source) throw new Error('Nothing selected to pin');
      if (requiresValueAlias && !effectiveValueCol.trim()) throw new Error('Choose a value alias for this SQL KPI.');
      if (format === 'currency' && (source.kind === 'sql' || source.report.customSql) && !currencyCode) {
        throw new Error('Enter the currency returned by the SQL query.');
      }

      let targetPageId = effectivePageId;
      let targetPageName = pages?.find(p => p.id === targetPageId)?.name || 'Overview';

      // Create an Overview page automatically if dashboard had 0 pages
      if (!targetPageId) {
        const createdPage = await api.post<DashboardPageModel>('/pages', {
          dashboardId,
          name: 'Overview',
          sortOrder: 0,
          slicers: []
        });
        targetPageId = createdPage.data.id;
        targetPageName = createdPage.data.name;
      }

      let queryConfig: WidgetQueryConfig;

      if (source.kind === 'sql' || source.report.customSql) {
        const sqlText = source.kind === 'sql' ? source.sql : (source.report.customSql || '');
        const sqlParameters = source.kind === 'sql' ? source.sqlParameters :
          parseSqlParameterDraft(storedSqlParameterDraft(source.report.filtersJson));
        const sqlTemplateRevisionId = source.kind === 'sql' ? source.sqlTemplateRevisionId :
          storedSqlTemplateRevisionId(source.report.filtersJson) || undefined;
        if (widgetType === 'kpi') {
          queryConfig = {
            baseTable: 'custom_sql',
            customSql: sqlText,
            sqlParameters,
            sqlTemplateRevisionId,
            valueField: effectiveValueCol || undefined,
            metrics: [
              {
                key: 'metric_val',
                table: 'custom_sql',
                field: effectiveValueCol || 'value',
                label: title.trim() || 'KPI',
                function: 'NONE',
                format
              }
            ]
          };
        } else if (widgetType === 'table') {
          queryConfig = {
            baseTable: 'custom_sql',
            customSql: sqlText,
            sqlParameters,
            sqlTemplateRevisionId,
            limit: 25
          };
        } else {
          queryConfig = {
            baseTable: 'custom_sql',
            customSql: sqlText,
            sqlParameters,
            sqlTemplateRevisionId,
            labelField: effectiveLabelCol || undefined,
            valueField: effectiveValueCol || undefined,
            dimensions: [
              {
                key: 'group_key',
                table: 'custom_sql',
                field: effectiveLabelCol || 'label',
                label: effectiveLabelCol || 'Category'
              }
            ],
            metrics: [
              {
                key: 'metric_val',
                table: 'custom_sql',
                field: effectiveValueCol || 'value',
                label: effectiveValueCol || 'Value',
                function: 'NONE',
                format
              }
            ]
          };
        }
      } else {
        // Structured Report -> WidgetQueryConfig
        const rep = source.report;
        const rawJoins = JSON.parse(rep.joinsJson || '[]') as ReportJoinItem[];
        const rawCols = JSON.parse(rep.columnsJson || '[]') as ReportColumnItem[];
        const rawFilters = JSON.parse(rep.filtersJson || '[]') as ReportFilterItem[];

        const metricCol =
          rawCols.find(c => `${c.table}.${c.field}` === effectiveValueCol) ||
          rawCols.find(c => ['SUM', 'COUNT', 'AVG', 'MIN', 'MAX'].includes(c.function || '')) ||
          rawCols[0];
        const dimCol =
          rawCols.find(c => `${c.table}.${c.field}` === effectiveLabelCol) ||
          rawCols.find(c => !c.function || c.function === 'NONE') ||
          rawCols[0];

        const joins = rawJoins.map(j => ({
          type: j.type,
          fromTable: j.fromTable ?? rep.baseTable,
          fromColumn: j.fromColumn,
          relatedTable: j.relatedTable,
          toColumn: j.toColumn
        }));
        const filters = rawFilters.map(f => ({
          table: f.table,
          field: f.field,
          operator: f.operator,
          value: f.value
        }));

        if (widgetType === 'kpi') {
          const fn =
            metricCol?.function && metricCol.function !== 'NONE'
              ? (metricCol.function as 'SUM' | 'COUNT' | 'AVG' | 'MIN' | 'MAX')
              : 'COUNT';
          queryConfig = {
            baseTable: rep.baseTable,
            joins,
            filters,
            metrics: [
              {
                key: 'metric_val',
                table: metricCol?.table || rep.baseTable,
                field: metricCol?.field || 'id',
                label: title.trim() || metricCol?.alias || 'Total',
                function: fn,
                format
              }
            ]
          };
        } else if (widgetType === 'table') {
          queryConfig = {
            baseTable: rep.baseTable,
            joins,
            filters,
            dimensions: rawCols
              .filter(c => !c.function || c.function === 'NONE')
              .map((c, index) => ({
                key: `col_${index}`,
                table: c.table,
                field: c.field,
                label: c.alias || c.field
              })),
            metrics: rawCols
              .filter(c => c.function && c.function !== 'NONE')
              .map((c, index) => ({
                key: `met_${index}`,
                table: c.table,
                field: c.field,
                label: c.alias || c.field,
                function: c.function as 'SUM' | 'COUNT' | 'AVG' | 'MIN' | 'MAX'
              })),
            limit: 25
          };
        } else {
          const fn =
            metricCol?.function && metricCol.function !== 'NONE'
              ? (metricCol.function as 'SUM' | 'COUNT' | 'AVG' | 'MIN' | 'MAX')
              : 'COUNT';
          queryConfig = {
            baseTable: rep.baseTable,
            joins,
            filters,
            dimensions: dimCol
              ? [
                  {
                    key: 'group_key',
                    table: dimCol.table,
                    field: dimCol.field,
                    label: dimCol.alias || dimCol.field
                  }
                ]
              : [],
            metrics: [
              {
                key: 'metric_val',
                table: metricCol?.table || rep.baseTable,
                field: metricCol?.field || 'id',
                label: metricCol?.alias || 'Value',
                function: fn,
                format
              }
            ],
            limit: 12
          };
        }
      }

      const activePageWidgetsCount = pages?.find(p => p.id === targetPageId)?.widgets?.length ?? 0;

      await api.post(`/pages/${targetPageId}/widgets`, {
        title: title.trim() || defaultTitle,
        subtitle: source.kind === 'sql' ? 'Custom SQL Query' : 'From Custom Report',
        type: widgetType,
        layout: {
          colSpan,
          height: widgetType === 'kpi' ? 'sm' : 'md',
          order: activePageWidgetsCount
        },
        queryConfig: { ...queryConfig, currencyCode: format === 'currency' ? currencyCode || undefined : undefined },
        visualConfig: {
          format,
          showLegend: widgetType === 'donut'
        }
      });

      let savedReport = false;
      if (source.kind === 'sql' && alsoSaveReport) {
        const colsJson = source.columns.map(c => ({
          table: 'custom_sql',
          field: c.name,
          alias: c.displayName || c.name,
          function: 'NONE'
        }));
        await api.post('/reports', {
          dashboardId,
          name: title.trim() || defaultTitle,
          description: `Saved while pinning ${widgetType.toUpperCase()} widget to ${targetPageName}`,
          baseTable: 'custom_sql',
          customSql: source.sql,
          columnsJson: JSON.stringify(colsJson),
          joinsJson: '[]',
          filtersJson: source.sqlParameters?.length || source.sqlTemplateRevisionId
            ? { sqlParameters: source.sqlParameters ?? [], sqlTemplateRevisionId: source.sqlTemplateRevisionId } : []
        });
        savedReport = true;
      }

      return { pageName: targetPageName, savedReport };
    },
    onSuccess: ({ pageName, savedReport }) => {
      queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      if (savedReport) {
        queryClient.invalidateQueries({ queryKey: ['reports', dashboardId] });
      }
      setErrorMsg('');
      onPinned(pageName);
      onClose();
    },
    onError: (err: unknown) => {
      setErrorMsg(getApiErrorMessage(err, 'Failed to pin widget to dashboard page'));
    }
  });

  if (!isOpen || !source) return null;

  return (
    <div className="fixed inset-0 z-50 bg-scrim/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-card-bg border border-card-border rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-card-border bg-surface-subtle flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-accent text-on-accent">
              <Pin className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-black text-text-main">Pin to Dashboard Page</h3>
              <p className="text-[11px] text-text-muted">
                Publish as a live KPI card, chart, or table on your visual dashboard.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-text-muted hover:text-text-main hover:bg-surface-hover/60 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            pinMutation.mutate();
          }}
          className="p-6 space-y-4 text-xs"
        >
          {errorMsg && (
            <div className="p-3 rounded-xl bg-danger-soft border border-danger-line text-danger-ink font-medium">
              {errorMsg}
            </div>
          )}

          <div>
            <label className="block font-bold text-text-muted uppercase tracking-wider text-[11px] mb-1.5">
              Card / Widget Title *
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Monthly Active Revenue"
              className="w-full rounded-xl border border-card-border px-3.5 py-2 text-sm text-text-main bg-card-bg"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block font-bold text-text-muted uppercase tracking-wider text-[11px] mb-1.5">
                Target Page
              </label>
              {loadingPages ? (
                <div className="py-2 text-text-muted">Loading pages...</div>
              ) : (
                <select
                  value={effectivePageId}
                  onChange={(e) => setSelectedPageId(e.target.value)}
                  className="w-full rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-text-main bg-card-bg"
                >
                  {pages && pages.length > 0 ? (
                    pages.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))
                  ) : (
                    <option value="">Overview (Will auto-create)</option>
                  )}
                </select>
              )}
            </div>

            <div>
              <label className="block font-bold text-text-muted uppercase tracking-wider text-[11px] mb-1.5">
                Display As
              </label>
              <select
                value={widgetType}
                onChange={(e) => {
                  const nextType = e.target.value as WidgetType;
                  setWidgetType(nextType);
                  setColSpan(nextType === 'kpi' ? 3 : nextType === 'table' ? 12 : 6);
                }}
                className="w-full rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-text-main bg-card-bg"
              >
                <option value="kpi">KPI Card (Single Metric)</option>
                <option value="bar">Bar Chart</option>
                <option value="donut">Donut Chart</option>
                <option value="line">Line Chart</option>
                <option value="table">Table Widget</option>
              </select>
            </div>
          </div>

          {widgetType !== 'table' && (requiresValueAlias || derivedColumns.length > 0) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {widgetType !== 'kpi' && (
                <div>
                  <label className="block font-bold text-text-muted uppercase tracking-wider text-[11px] mb-1.5">
                    Category / Label Column
                  </label>
                  <select
                    value={effectiveLabelCol}
                    onChange={(e) => setLabelColumn(e.target.value)}
                    className="w-full rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-text-main bg-card-bg"
                  >
                    {derivedColumns.map(c => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor={valueColumnId} className="block font-bold text-text-muted uppercase tracking-wider text-[11px] mb-1.5">
                  {requiresValueAlias ? 'Value alias' : 'Metric / Value Column'}
                </label>
                {derivedColumns.length ? (
                  <select
                    id={valueColumnId}
                    required={requiresValueAlias}
                    value={effectiveValueCol}
                    onChange={(e) => setValueColumn(e.target.value)}
                    className="w-full rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-text-main bg-card-bg"
                  >
                    {requiresValueAlias && <option value="" disabled>Choose value alias</option>}
                    {derivedColumns.map(c => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={valueColumnId}
                    required
                    value={valueColumn}
                    onChange={e => setValueColumn(e.target.value)}
                    placeholder="e.g. payment_count"
                    className="w-full rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-text-main bg-card-bg"
                  />
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block font-bold text-text-muted uppercase tracking-wider text-[11px] mb-1.5">
                Number Format
              </label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'default' | 'number' | 'currency' | 'percent')}
                className="w-full rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-text-main bg-card-bg"
              >
                <option value="number">Number (1,250)</option>
                <option value="currency">Currency</option>
                <option value="percent">Percent (%)</option>
                <option value="default">Default</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-text-muted uppercase tracking-wider text-[11px] mb-1.5">
                Card Width
              </label>
              <select
                value={colSpan}
                onChange={(e) => setColSpan(Number(e.target.value))}
                className="w-full rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-text-main bg-card-bg"
              >
                <option value={3}>1/4 Width (KPI Card)</option>
                <option value={4}>1/3 Width</option>
                <option value={6}>1/2 Width</option>
                <option value={8}>2/3 Width</option>
                <option value={9}>3/4 Width</option>
                <option value={12}>Full Width</option>
              </select>
            </div>
          </div>

          {format === 'currency' && (
            <label className="block space-y-1 text-xs font-semibold">
              Currency code
              <input value={currencyCode} maxLength={3} placeholder="e.g. INR"
                onChange={event => setCurrencyCode(event.target.value.trim().toUpperCase())}
                className="block w-full rounded-lg border border-card-border px-3 py-2"
              />
              <span className="block font-normal text-text-muted">
                {source.kind === 'sql' || source.report.customSql
                  ? 'Enter the single currency already used by the SQL result.'
                  : 'Optional when the report already filters to one currency or groups by currency.'}
              </span>
            </label>
          )}
          {source.kind === 'sql' && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-card-border bg-surface-subtle cursor-pointer hover:border-accent-line transition-colors">
              <input
                type="checkbox"
                checked={alsoSaveReport}
                onChange={(e) => setAlsoSaveReport(e.target.checked)}
                className="mt-0.5 rounded border-card-border text-accent focus:ring-focus"
              />
              <div>
                <div className="text-xs font-bold text-text-main">
                  Also save query to Custom Reports list
                </div>
                <div className="text-[11px] text-text-muted mt-0.5">
                  Optional — keeps the SQL template in Custom Reports so it can also be previewed, exported, or assigned to Admins.
                </div>
              </div>
            </label>
          )}

          <div className="pt-4 border-t border-card-border flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-card-bg border border-card-border font-bold text-text-muted hover:text-text-main cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pinMutation.isPending}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-accent hover:bg-accent-hover text-on-accent font-bold shadow-md cursor-pointer disabled:opacity-50"
            >
              {pinMutation.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Pinning...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Pin to Page
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
