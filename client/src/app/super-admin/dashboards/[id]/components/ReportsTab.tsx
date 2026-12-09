'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import {
  Check,
  ArrowLeft,
  Eye,
  Trash2,
  Plus,
  Edit2,
  Users,
  Pin,
  Database,
  Sliders,
  Sparkles,
  Hash,
  BarChart3,
  Table as TableIcon,
  ExternalLink
} from 'lucide-react';
import { REPORT_PRESETS, ReportPreset } from '@/lib/presets';
import { AdminUserSummary, SchemaModelMeta, TableRelationMeta, getApiErrorMessage } from '@/lib/types';
import { DashboardPageModel, DashboardWidgetModel, WidgetQueryConfig, safeParseJson } from '@/lib/biTypes';
import ConfirmationModal from '@/components/ConfirmationModal';
import WidgetEditorDrawer from '@/components/bi/WidgetEditorDrawer';
import ReportBuilderForm from './ReportBuilderForm';
import CustomSqlStudio from './CustomSqlStudio';
import PinToDashboardModal, { PinSource } from './PinToDashboardModal';
import {
  ReportAssignmentsModal,
  ReportPreviewModal,
  ReportPreviewPayload,
  ReportSuggestionsModal
} from './ReportModals';
import {
  ReportAssignmentRecord,
  ReportColumnItem,
  ReportFilterItem,
  ReportJoinItem,
  ReportRecord,
  ReportSuggestionItem,
  autoMapPreset
} from './reportPresetMapper';

interface ReportsTabProps {
  dashboardId: string;
  dashboard?: {
    models?: SchemaModelMeta[];
    dataSource?: {
      currencySymbol?: string;
      relations?: TableRelationMeta[];
    } | null;
  };
}

const WIDGET_TYPE_LABELS: Record<string, string> = {
  kpi: 'KPI Card',
  bar: 'Bar Chart',
  line: 'Line Chart',
  area: 'Area Chart',
  donut: 'Donut Chart',
  table: 'Table'
};

export default function ReportsTab({ dashboardId, dashboard }: ReportsTabProps) {
  const queryClient = useQueryClient();
  const models = dashboard?.models || [];
  const relations = dashboard?.dataSource?.relations || [];
  const currencySymbol = dashboard?.dataSource?.currencySymbol || '$';

  const [reportsSuccess, setReportsSuccess] = useState('');
  const [reportsError, setReportsError] = useState('');
  const [isCreatingReport, setIsCreatingReport] = useState(false);
  const [showDraft, setShowDraft] = useState(false);
  const [builderMode, setBuilderMode] = useState<'sql' | 'visual'>('visual');
  const [editingReport, setEditingReport] = useState<ReportRecord | null>(null);
  const [pinSource, setPinSource] = useState<PinSource | null>(null);
  const [reportName, setReportName] = useState('');
  const [reportDescription, setReportDescription] = useState('');
  const [reportBaseTable, setReportBaseTable] = useState('');
  const [reportJoins, setReportJoins] = useState<ReportJoinItem[]>([]);
  const [reportSelectedColumns, setReportSelectedColumns] = useState<string[]>([]);
  const [reportColumnAliases, setReportColumnAliases] = useState<Record<string, string>>({});
  const [reportColumnFunctions, setReportColumnFunctions] = useState<Record<string, string>>({});
  const [reportDefaultSortColumn, setReportDefaultSortColumn] = useState('');
  const [reportDefaultSortOrder, setReportDefaultSortOrder] = useState('ASC');
  const [reportFilters, setReportFilters] = useState<ReportFilterItem[]>([]);
  const [assigningReport, setAssigningReport] = useState<ReportRecord | null>(null);
  const [assignmentUpdates, setAssignmentUpdates] = useState<
    Record<string, { assigned: boolean; canExport: boolean; existingAssignmentId?: string }>
  >({});
  const [previewingReport, setPreviewingReport] = useState<ReportRecord | null>(null);
  const [widgetFilter, setWidgetFilter] = useState<'all' | 'kpi' | 'chart' | 'table'>('all');
  const [editingWidgetEntry, setEditingWidgetEntry] = useState<{
    widget: DashboardWidgetModel;
    pageId: string;
    pageWidgetCount: number;
  } | null>(null);

  const [selectedPresetId, setSelectedPresetId] = useState('');
  const [presetWarnings, setPresetWarnings] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const [activePreset, setActivePreset] = useState<ReportPreset | null>(null);
  const [tableMappings, setTableMappings] = useState<Record<string, string>>({});
  const [columnMappings, setColumnMappings] = useState<Record<string, string>>({});
  const [showMappingAssistant, setShowMappingAssistant] = useState(false);

  const [confirmConfig, setConfirmConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });

  const { data: reports, isPending: loadingReports, isError: failedReports, refetch: refetchReports } = useQuery<ReportRecord[]>({
    queryKey: ['reports', dashboardId],
    queryFn: () => api.get<ReportRecord[]>('/reports', { params: { dashboardId } }).then(res => res.data)
  });

  const { data: dashboardPages, isLoading: loadingPages } = useQuery<DashboardPageModel[]>({
    queryKey: ['dashboard-pages', dashboardId],
    queryFn: () => api.get<DashboardPageModel[]>(`/pages/dashboard/${dashboardId}`).then(res => res.data)
  });

  const allWidgets = useMemo(() => {
    if (!dashboardPages) return [];
    return dashboardPages.flatMap((page) =>
      (page.widgets || []).map((widget) => {
        const qCfg = safeParseJson<Partial<WidgetQueryConfig>>(widget.queryConfigJson, {});
        const isSql = widget.type !== undefined && (qCfg.baseTable === 'custom_sql' || !!qCfg.customSql);
        return {
          widget,
          pageId: page.id,
          pageName: page.name,
          pageWidgetCount: page.widgets?.length || 0,
          isSql,
          baseTable: qCfg.baseTable || '—'
        };
      })
    );
  }, [dashboardPages]);

  const widgetCounts = useMemo(() => {
    let kpi = 0;
    let chart = 0;
    let table = 0;
    for (const item of allWidgets) {
      if (item.widget.type === 'kpi') kpi++;
      else if (item.widget.type === 'table') table++;
      else chart++;
    }
    return { all: allWidgets.length, kpi, chart, table };
  }, [allWidgets]);

  const filteredWidgets = useMemo(() => {
    if (widgetFilter === 'all') return allWidgets;
    if (widgetFilter === 'kpi') return allWidgets.filter(w => w.widget.type === 'kpi');
    if (widgetFilter === 'table') return allWidgets.filter(w => w.widget.type === 'table');
    return allWidgets.filter(w => w.widget.type !== 'kpi' && w.widget.type !== 'table');
  }, [allWidgets, widgetFilter]);

  const { data: admins } = useQuery<AdminUserSummary[]>({
    queryKey: ['admins'],
    queryFn: () => api.get<AdminUserSummary[]>('/admins').then(res => res.data)
  });

  const { data: reportAssignments, refetch: refetchAssignments } = useQuery<ReportAssignmentRecord[]>({
    queryKey: ['reportAssignments'],
    queryFn: () => api.get<ReportAssignmentRecord[]>('/assignments/reports').then(res => res.data)
  });

  const { data: previewData, isLoading: isPreviewLoading, error: previewError } = useQuery<ReportPreviewPayload>({
    queryKey: ['report-preview', previewingReport?.id],
    queryFn: () =>
      api.get<ReportPreviewPayload>(`/reports/${previewingReport?.id}/query`, { params: { limit: 10 } }).then(res => res.data),
    enabled: !!previewingReport,
    retry: false
  });

  const { data: suggestions, isLoading: loadingSuggestions, refetch: refetchSuggestions } = useQuery<ReportSuggestionItem[]>({
    queryKey: ['report-suggestions', dashboardId],
    queryFn: () => api.get<ReportSuggestionItem[]>('/reports/suggestions', { params: { dashboardId } }).then(res => res.data),
    enabled: showSuggestions
  });

  const resetReportForm = () => {
    setIsCreatingReport(false);
    setShowDraft(false);
    setEditingReport(null);
    setReportName('');
    setReportDescription('');
    setReportBaseTable('');
    setReportJoins([]);
    setReportSelectedColumns([]);
    setReportColumnAliases({});
    setReportColumnFunctions({});
    setReportDefaultSortColumn('');
    setReportDefaultSortOrder('ASC');
    setReportFilters([]);
    setSelectedPresetId('');
    setPresetWarnings([]);
    setActivePreset(null);
    setTableMappings({});
    setColumnMappings({});
    setShowMappingAssistant(false);
  };

  const discardReportDraft = () => {
    if (!window.confirm('Discard unsaved changes to this report?')) return;
    setReportsError('');
    resetReportForm();
  };

  const createReportMutation = useMutation({
    mutationFn: (newReport: Record<string, unknown>) => api.post('/reports', newReport),
    onSuccess: () => {
      refetchReports();
      resetReportForm();
      setReportsSuccess('Report created successfully.');
      setReportsError('');
    },
    onError: (err: unknown) => {
      setReportsError(getApiErrorMessage(err, 'Failed to create report'));
      setReportsSuccess('');
    }
  });

  const updateReportMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) => api.put(`/reports/${id}`, data),
    onSuccess: () => {
      refetchReports();
      resetReportForm();
      setReportsSuccess('Report updated successfully.');
      setReportsError('');
    },
    onError: (err: unknown) => {
      setReportsError(getApiErrorMessage(err, 'Failed to update report'));
      setReportsSuccess('');
    }
  });

  const deleteReportMutation = useMutation({
    mutationFn: (reportId: string) => api.delete(`/reports/${reportId}`),
    onSuccess: () => {
      refetchReports();
      setReportsSuccess('Report deleted successfully.');
      setReportsError('');
    },
    onError: (err: unknown) => {
      setReportsError(getApiErrorMessage(err, 'Failed to delete report'));
      setReportsSuccess('');
    }
  });

  const deleteWidgetMutation = useMutation({
    mutationFn: (widgetId: string) => api.delete(`/pages/widgets/${widgetId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
      setReportsSuccess('Dashboard KPI / widget deleted successfully.');
      setReportsError('');
    },
    onError: (err: unknown) => {
      setReportsError(getApiErrorMessage(err, 'Failed to delete widget'));
      setReportsSuccess('');
    }
  });

  const saveAssignmentsMutation = useMutation({
    mutationFn: async ({
      reportId,
      updates
    }: {
      reportId: string;
      updates: Array<{ userId: string; assigned: boolean; canExport: boolean; existingAssignmentId?: string }>;
    }) => {
      for (const u of updates) {
        if (u.assigned) {
          await api.post('/assignments/reports', { userId: u.userId, reportId, canExport: u.canExport });
        } else if (u.existingAssignmentId) {
          await api.delete(`/assignments/reports/${u.existingAssignmentId}`);
        }
      }
    },
    onSuccess: () => {
      refetchAssignments();
      setAssigningReport(null);
      setReportsSuccess('Report assignments updated successfully.');
      setReportsError('');
    },
    onError: (err: unknown) => {
      setReportsError(getApiErrorMessage(err, 'Failed to save assignments'));
      setReportsSuccess('');
    }
  });

  const applyMappedPreset = (preset: ReportPreset, tMap: Record<string, string>, cMap: Record<string, string>) => {
    const existingTableNames = new Set(models.map(m => m.name));
    const existingColumnsMap = new Map(models.map(m => [m.name, new Set(m.fields?.map(f => f.name) || [])]));
    const warnings: string[] = [];

    const mappedBase = tMap[preset.baseTable] || preset.baseTable;
    if (!existingTableNames.has(mappedBase)) {
      warnings.push(`Mapped base table "${mappedBase}" (originally "${preset.baseTable}") is not in your schema.`);
    }

    const loadedJoins: ReportJoinItem[] = preset.joins.map(j => {
      const mappedJoinTable = tMap[j.relatedTable] || j.relatedTable;
      if (!existingTableNames.has(mappedJoinTable)) {
        warnings.push(`Mapped join table "${mappedJoinTable}" (originally "${j.relatedTable}") is not in your schema.`);
      }
      return {
        type: j.type,
        relatedTable: mappedJoinTable,
        fromColumn: cMap[`${preset.baseTable}.${j.fromColumn}`] || j.fromColumn,
        toColumn: cMap[`${j.relatedTable}.${j.toColumn}`] || j.toColumn
      };
    });

    const loadedColumns: string[] = [];
    const loadedAliases: Record<string, string> = {};
    const loadedFunctions: Record<string, string> = {};
    preset.columns.forEach(c => {
      const mappedTable = tMap[c.table] || c.table;
      const mappedCol = cMap[`${c.table}.${c.field}`] || c.field;
      const tableCols = existingColumnsMap.get(mappedTable);
      if (!existingTableNames.has(mappedTable)) {
        warnings.push(`Mapped column table "${mappedTable}" is not in your schema.`);
      } else if (tableCols && !tableCols.has(mappedCol)) {
        warnings.push(`Mapped column "${mappedCol}" is not in table "${mappedTable}".`);
      }
      const colKey = `${mappedTable}.${mappedCol}`;
      loadedColumns.push(colKey);
      loadedAliases[colKey] = c.alias || '';
      loadedFunctions[colKey] = c.function || 'NONE';
    });

    const loadedFilters: ReportFilterItem[] = preset.filters.map(f => {
      const mappedTable = tMap[f.table] || f.table;
      const mappedCol = cMap[`${f.table}.${f.field}`] || f.field;
      return { table: mappedTable, field: mappedCol, operator: f.operator, value: f.value };
    });

    setReportName(preset.name);
    setReportDescription(preset.description);
    setReportBaseTable(mappedBase);
    setReportJoins(loadedJoins);
    setReportSelectedColumns(loadedColumns);
    setReportColumnAliases(loadedAliases);
    setReportColumnFunctions(loadedFunctions);
    setReportDefaultSortColumn('');
    setReportDefaultSortOrder('ASC');
    setReportFilters(loadedFilters);
    setPresetWarnings(warnings);
  };

  const handleLoadPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    setPresetWarnings([]);
    if (!presetId) {
      setActivePreset(null);
      setTableMappings({});
      setColumnMappings({});
      return;
    }

    let preset: ReportPreset | null = null;
    for (const cat of Object.values(REPORT_PRESETS)) {
      const found = cat.presets.find(p => p.id === presetId);
      if (found) {
        preset = found;
        break;
      }
    }
    if (!preset) return;

    const { tableMap, columnMap } = autoMapPreset(preset, models);
    setActivePreset(preset);
    setTableMappings(tableMap);
    setColumnMappings(columnMap);
    applyMappedPreset(preset, tableMap, columnMap);
  };

  const handleTableMapChange = (presetTable: string, actualTable: string) => {
    if (!activePreset) return;
    const newTMap = { ...tableMappings, [presetTable]: actualTable };
    const newCMap = { ...columnMappings };
    const model = models.find(m => m.name === actualTable);
    const fields = model?.fields?.filter(f => f.isVisible) || [];
    const firstCol = fields[0]?.name || '';

    const matchCol = (colName: string) => {
      const pc = colName.toLowerCase();
      const matched = fields.find(
        f => f.name.toLowerCase() === pc || pc.includes(f.name.toLowerCase()) || f.name.toLowerCase().includes(pc)
      );
      return matched ? matched.name : firstCol;
    };

    activePreset.columns.forEach(c => {
      if (c.table === presetTable) newCMap[`${c.table}.${c.field}`] = matchCol(c.field);
    });
    activePreset.filters.forEach(f => {
      if (f.table === presetTable) newCMap[`${f.table}.${f.field}`] = matchCol(f.field);
    });
    activePreset.joins.forEach(j => {
      if (j.relatedTable === presetTable) newCMap[`${j.relatedTable}.${j.toColumn}`] = matchCol(j.toColumn);
      if (activePreset.baseTable === presetTable) newCMap[`${activePreset.baseTable}.${j.fromColumn}`] = matchCol(j.fromColumn);
    });

    setTableMappings(newTMap);
    setColumnMappings(newCMap);
    applyMappedPreset(activePreset, newTMap, newCMap);
  };

  const handleColumnMapChange = (presetColKey: string, actualCol: string) => {
    if (!activePreset) return;
    const newCMap = { ...columnMappings, [presetColKey]: actualCol };
    setColumnMappings(newCMap);
    applyMappedPreset(activePreset, tableMappings, newCMap);
  };

  const handleApplySuggestion = (sug: ReportSuggestionItem) => {
    if (isCreatingReport && !window.confirm('Replace the current report draft?')) return;
    setReportsError('');
    setReportName(sug.name);
    setReportDescription(sug.description);
    setReportBaseTable(sug.baseTable);
    setReportJoins(sug.joins);
    const loadedCols: string[] = [];
    const loadedAliases: Record<string, string> = {};
    const loadedFns: Record<string, string> = {};
    sug.columns.forEach(c => {
      const key = `${c.table}.${c.field}`;
      loadedCols.push(key);
      loadedAliases[key] = c.alias || '';
      loadedFns[key] = c.function || 'NONE';
    });
    setReportSelectedColumns(loadedCols);
    setReportColumnAliases(loadedAliases);
    setReportColumnFunctions(loadedFns);
    setReportDefaultSortColumn(sug.defaultSortColumn || '');
    setReportDefaultSortOrder(sug.defaultSortOrder || 'ASC');
    setReportFilters(sug.filters || []);
    setPresetWarnings([]);
    setShowSuggestions(false);
    setBuilderMode('visual');
    setIsCreatingReport(true);
    setShowDraft(true);
  };

  const handleReportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setReportsError('');
    setReportsSuccess('');
    if (!reportName || !reportBaseTable || reportSelectedColumns.length === 0) {
      setReportsError('Report Name, Base Table, and at least one Selected Column are required.');
      return;
    }

    const cols: ReportColumnItem[] = reportSelectedColumns.map(colStr => {
      const [table, field] = colStr.split('.');
      return {
        table,
        field,
        alias: reportColumnAliases[colStr] || '',
        function: reportColumnFunctions[colStr] || 'NONE'
      };
    });

    const data = {
      dashboardId,
      name: reportName,
      description: reportDescription,
      baseTable: reportBaseTable,
      columnsJson: JSON.stringify(cols),
      joinsJson: JSON.stringify(reportJoins),
      filtersJson: JSON.stringify(reportFilters),
      defaultSortColumn: reportDefaultSortColumn || null,
      defaultSortOrder: reportDefaultSortOrder || 'ASC'
    };

    if (editingReport) {
      updateReportMutation.mutate({ id: editingReport.id, data });
    } else {
      createReportMutation.mutate(data);
    }
  };

  const handleEditReport = (report: ReportRecord) => {
    if (isCreatingReport && editingReport?.id === report.id) {
      setShowDraft(true);
      return;
    }
    if (isCreatingReport && !window.confirm('Replace the current report draft?')) return;
    setReportsError('');
    setEditingReport(report);
    setShowDraft(true);
    if (report.customSql) {
      setBuilderMode('sql');
      setIsCreatingReport(true);
      return;
    }
    setBuilderMode('visual');
    setReportName(report.name);
    setReportDescription(report.description || '');
    setReportBaseTable(report.baseTable);

    const cols = JSON.parse(report.columnsJson || '[]') as ReportColumnItem[];
    setReportSelectedColumns(cols.map(c => `${c.table}.${c.field}`));
    setReportColumnAliases(
      cols.reduce<Record<string, string>>((acc, c) => {
        acc[`${c.table}.${c.field}`] = c.alias || '';
        return acc;
      }, {})
    );
    setReportColumnFunctions(
      cols.reduce<Record<string, string>>((acc, c) => {
        acc[`${c.table}.${c.field}`] = c.function || 'NONE';
        return acc;
      }, {})
    );
    setReportDefaultSortColumn(report.defaultSortColumn || '');
    setReportDefaultSortOrder(report.defaultSortOrder || 'ASC');
    setReportJoins(JSON.parse(report.joinsJson || '[]') as ReportJoinItem[]);
    setReportFilters(JSON.parse(report.filtersJson || '[]') as ReportFilterItem[]);
    setIsCreatingReport(true);
  };

  const openAssignmentsModal = (report: ReportRecord) => {
    setAssigningReport(report);
    const curAssignments = reportAssignments?.filter(ra => ra.reportId === report.id) || [];
    const initialUpdates: Record<string, { assigned: boolean; canExport: boolean; existingAssignmentId?: string }> = {};
    admins?.forEach(admin => {
      const match = curAssignments.find(ra => ra.userId === admin.id);
      initialUpdates[admin.id] = {
        assigned: !!match,
        canExport: match ? match.canExport : false,
        existingAssignmentId: match?.id
      };
    });
    setAssignmentUpdates(initialUpdates);
  };

  return (
    <div className="space-y-6">
      {reportsSuccess && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm p-4 rounded-xl flex items-center gap-2.5">
          <Check className="h-4.5 w-4.5 text-emerald-600 shrink-0" />
          <span className="font-semibold leading-relaxed">{reportsSuccess}</span>
        </div>
      )}
      <div aria-live="polite">
        {reportsError && (!isCreatingReport || builderMode !== 'visual') && (
          <p className="bg-red-50 border border-red-200 text-red-800 text-sm p-4 rounded-xl leading-relaxed">
            {reportsError}
          </p>
        )}
      </div>

      {isCreatingReport && (
        <div hidden={!showDraft} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setShowDraft(false)}
              className="inline-flex items-center gap-2 rounded-lg border border-card-border bg-white px-3 py-2 text-sm font-semibold text-text-main hover:bg-slate-50"
            >
              <ArrowLeft aria-hidden="true" className="h-4 w-4" /> Back to Reports and KPIs
            </button>
            <span className="text-sm font-semibold text-text-muted">{editingReport ? `Editing ${editingReport.name}` : 'New report draft'}</span>
          </div>
          {!editingReport && (
            <div className="bg-white border border-card-border rounded-2xl p-2 inline-flex flex-wrap items-center gap-1.5 shadow-xs">
              <button
                type="button"
                onClick={() => setBuilderMode('sql')}
                aria-pressed={builderMode === 'sql'}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer transition-all ${
                  builderMode === 'sql'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-text-muted hover:text-text-main hover:bg-slate-50'
                }`}
              >
                <Database className="h-3.5 w-3.5" />
                SQL query
              </button>
              <button
                type="button"
                onClick={() => setBuilderMode('visual')}
                aria-pressed={builderMode === 'visual'}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer transition-all ${
                  builderMode === 'visual'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-text-muted hover:text-text-main hover:bg-slate-50'
                }`}
              >
                <Sliders className="h-3.5 w-3.5" />
                Visual builder
              </button>
            </div>
          )}

          {(!editingReport || builderMode === 'sql') && (
            <div hidden={builderMode !== 'sql'}>
            <CustomSqlStudio
              key={editingReport?.id || 'new-sql'}
              dashboardId={dashboardId}
              models={models}
              editingReportId={editingReport?.id}
              initialName={editingReport?.name || ''}
              initialDescription={editingReport?.description || ''}
              initialSql={editingReport?.customSql || ''}
              onSaved={(msg) => {
                setReportsSuccess(msg);
                setReportsError('');
                resetReportForm();
                refetchReports();
              }}
              onRequestPin={(source) => setPinSource(source)}
              onCancel={discardReportDraft}
            />
            </div>
          )}
          {builderMode === 'visual' && (
            <ReportBuilderForm
              models={models}
              isEditing={!!editingReport}
              isSubmitting={createReportMutation.isPending || updateReportMutation.isPending}
              submitError={reportsError}
              reportName={reportName}
              setReportName={setReportName}
              reportDescription={reportDescription}
              setReportDescription={setReportDescription}
              reportBaseTable={reportBaseTable}
              setReportBaseTable={setReportBaseTable}
              reportJoins={reportJoins}
              setReportJoins={setReportJoins}
              reportSelectedColumns={reportSelectedColumns}
              setReportSelectedColumns={setReportSelectedColumns}
              reportColumnAliases={reportColumnAliases}
              setReportColumnAliases={setReportColumnAliases}
              reportColumnFunctions={reportColumnFunctions}
              setReportColumnFunctions={setReportColumnFunctions}
              reportDefaultSortColumn={reportDefaultSortColumn}
              setReportDefaultSortColumn={setReportDefaultSortColumn}
              reportDefaultSortOrder={reportDefaultSortOrder}
              setReportDefaultSortOrder={setReportDefaultSortOrder}
              reportFilters={reportFilters}
              setReportFilters={setReportFilters}
              selectedPresetId={selectedPresetId}
              activePreset={activePreset}
              presetWarnings={presetWarnings}
              tableMappings={tableMappings}
              columnMappings={columnMappings}
              showMappingAssistant={showMappingAssistant}
              setShowMappingAssistant={setShowMappingAssistant}
              onLoadPreset={handleLoadPreset}
              onTableMapChange={handleTableMapChange}
              onColumnMapChange={handleColumnMapChange}
              onOpenSuggestions={() => {
                setShowSuggestions(true);
                refetchSuggestions();
              }}
              onSubmit={handleReportSubmit}
              onCancel={discardReportDraft}
            />
          )}
        </div>
      )}
      {!showDraft && (
        <div className="bg-white border border-card-border rounded-2xl p-5 sm:p-6.5 shadow-md space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-card-border pb-5">
            <div>
              <h2 className="text-lg font-bold text-text-main">Reports</h2>
              <p className="text-sm text-text-muted mt-1">
                Build a report, assign it to admins, or pin it to a dashboard page.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => {
                  setShowSuggestions(true);
                  refetchSuggestions();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white hover:bg-indigo-50 border border-indigo-200 px-3.5 py-2.5 text-xs font-bold text-indigo-700 cursor-pointer transition-all"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Auto-Suggest
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!isCreatingReport) {
                    setReportsError('');
                    setBuilderMode('visual');
                    setIsCreatingReport(true);
                  }
                  setShowDraft(true);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 px-4 sm:px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-md transition-all cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                {isCreatingReport ? 'Resume draft' : 'New report'}
              </button>
            </div>
          </div>

          {loadingReports ? (
            <p role="status" className="text-sm text-text-muted">Loading reports…</p>
          ) : failedReports ? (
            <div role="alert" className="flex items-center gap-3 text-sm text-red-800">
              Could not load reports.
              <button type="button" onClick={() => refetchReports()} className="font-semibold underline">Try again</button>
            </div>
          ) : reports && reports.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-card-border text-sm text-text-main">
                <thead>
                  <tr className="text-[10px] text-text-muted font-bold uppercase tracking-widest text-left">
                    <th className="pb-3 pr-4">Report Name</th>
                    <th className="pb-3 pr-4">Mode / Source</th>
                    <th className="pb-3 pr-4">Columns</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border font-medium">
                  {reports.map((report) => {
                    const colsCount = (JSON.parse(report.columnsJson || '[]') as unknown[]).length;
                    const isSql = !!report.customSql;
                    return (
                      <tr key={report.id} className="hover:bg-slate-50 transition-colors">
                        <td className="py-4 pr-4">
                          <div className="font-bold text-text-main">{report.name}</div>
                          {report.description && (
                            <div className="text-xs text-text-muted mt-0.5 font-normal">{report.description}</div>
                          )}
                        </td>
                        <td className="py-4 pr-4">
                          {isSql ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-[11px] font-bold text-indigo-700">
                              <Database className="h-3 w-3" /> SQL Query
                            </span>
                          ) : (
                            <span className="font-mono text-xs text-text-main">{report.baseTable}</span>
                          )}
                        </td>
                        <td className="py-4 pr-4 text-xs font-semibold text-text-muted">
                          {colsCount > 0 ? `${colsCount} col(s)` : 'Dynamic SQL'}
                        </td>
                        <td className="py-4 text-right">
                          <div className="flex flex-wrap justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setPreviewingReport(report)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 rounded-lg transition-all cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5 text-emerald-600" /> Preview
                            </button>
                            <button
                              type="button"
                              onClick={() => setPinSource({ kind: 'report', report })}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 rounded-lg transition-all cursor-pointer"
                            >
                              <Pin className="h-3.5 w-3.5 text-amber-600" /> Pin KPI / Chart
                            </button>
                            <button
                              type="button"
                              onClick={() => openAssignmentsModal(report)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 rounded-lg transition-all cursor-pointer"
                            >
                              <Users className="h-3.5 w-3.5" /> Assign
                            </button>
                            <button
                              type="button"
                              onClick={() => handleEditReport(report)}
                              className="p-1.5 text-text-muted hover:text-text-main hover:bg-slate-100 rounded-lg transition-all cursor-pointer"
                            >
                              <Edit2 className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmConfig({
                                  isOpen: true,
                                  title: 'Delete Report Template',
                                  message: `Are you sure you want to delete "${report.name}"?`,
                                  onConfirm: () => {
                                    deleteReportMutation.mutate(report.id);
                                    setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                                  }
                                })
                              }
                              disabled={deleteReportMutation.isPending}
                              className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition-all cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="h-4.5 w-4.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-12 sm:p-16 border border-dashed border-card-border bg-slate-50 rounded-2xl text-center text-text-muted font-medium">
              No reports yet. Create a report with the visual builder or a read-only SQL query.
            </div>
          )}
        </div>
      )}

      {!showDraft && (
        <div className="bg-white border border-card-border rounded-2xl p-5 sm:p-6.5 shadow-md space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-card-border pb-5">
            <div>
              <h2 className="text-lg font-bold text-text-main">Dashboard KPIs &amp; Widgets</h2>
              <p className="text-sm text-text-muted mt-1">
                KPI cards, charts, and tables pinned directly to your dashboard pages (via SQL Studio, Ask AI, or Auto-Generate).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'all', label: `All (${widgetCounts.all})` },
                  { id: 'kpi', label: `KPIs (${widgetCounts.kpi})` },
                  { id: 'chart', label: `Charts (${widgetCounts.chart})` },
                  { id: 'table', label: `Tables (${widgetCounts.table})` }
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setWidgetFilter(pill.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    widgetFilter === pill.id
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-white text-text-muted border-card-border hover:text-text-main hover:bg-slate-50'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
              <Link
                href={`/admin/dashboard/${dashboardId}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-xs transition-all"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                View Live
              </Link>
            </div>
          </div>

          {loadingPages ? (
            <div className="py-10 text-center text-xs font-semibold text-text-muted">
              Loading dashboard KPIs &amp; widgets...
            </div>
          ) : filteredWidgets.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-card-border text-sm text-text-main">
                <thead>
                  <tr className="text-[10px] text-text-muted font-bold uppercase tracking-widest text-left">
                    <th className="pb-3 pr-4">Widget / KPI Title</th>
                    <th className="pb-3 pr-4">Dashboard Page</th>
                    <th className="pb-3 pr-4">Type</th>
                    <th className="pb-3 pr-4">Source</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border font-medium">
                  {filteredWidgets.map(({ widget, pageId, pageName, pageWidgetCount, isSql, baseTable }) => (
                    <tr key={widget.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-3.5 pr-4">
                        <div className="font-bold text-text-main">{widget.title}</div>
                        {widget.subtitle && (
                          <div className="text-xs text-text-muted mt-0.5 font-normal">{widget.subtitle}</div>
                        )}
                      </td>
                      <td className="py-3.5 pr-4 text-xs font-semibold text-text-main">
                        {pageName}
                      </td>
                      <td className="py-3.5 pr-4">
                        {widget.type === 'kpi' ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-800">
                            <Hash className="h-3 w-3" /> KPI Card
                          </span>
                        ) : widget.type === 'table' ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 border border-card-border text-[11px] font-bold text-text-main">
                            <TableIcon className="h-3 w-3" /> Table
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-700">
                            <BarChart3 className="h-3 w-3" /> {WIDGET_TYPE_LABELS[widget.type] || widget.type}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 pr-4">
                        {isSql ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-[11px] font-bold text-indigo-700">
                            <Database className="h-3 w-3" /> SQL Query
                          </span>
                        ) : (
                          <span className="font-mono text-xs text-text-muted">{baseTable}</span>
                        )}
                      </td>
                      <td className="py-3.5 text-right">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setEditingWidgetEntry({
                                widget,
                                pageId,
                                pageWidgetCount
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold bg-white text-text-main border border-card-border hover:bg-slate-100 rounded-lg transition-all cursor-pointer"
                            title="Edit KPI / Widget"
                          >
                            <Edit2 className="h-3.5 w-3.5" /> Edit
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmConfig({
                                isOpen: true,
                                title: 'Delete Dashboard Widget',
                                message: `Remove "${widget.title}" from "${pageName}"?`,
                                onConfirm: () => {
                                  deleteWidgetMutation.mutate(widget.id);
                                  setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                                }
                              })
                            }
                            disabled={deleteWidgetMutation.isPending}
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition-all cursor-pointer disabled:opacity-50"
                            title="Delete Widget"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-10 border border-dashed border-card-border bg-slate-50 rounded-2xl text-center text-xs text-text-muted font-medium">
              No matching widgets on this dashboard yet. Pin a KPI or chart from Smart SQL Query Studio or use Auto-Generate.
            </div>
          )}
        </div>
      )}

      <ReportAssignmentsModal
        report={assigningReport}
        admins={admins}
        assignmentUpdates={assignmentUpdates}
        setAssignmentUpdates={setAssignmentUpdates}
        onSave={() => {
          if (!assigningReport) return;
          const updates = Object.entries(assignmentUpdates).map(([userId, data]) => ({ userId, ...data }));
          saveAssignmentsMutation.mutate({ reportId: assigningReport.id, updates });
        }}
        onClose={() => setAssigningReport(null)}
        isSaving={saveAssignmentsMutation.isPending}
      />

      <ReportPreviewModal
        report={previewingReport}
        previewData={previewData}
        isLoading={isPreviewLoading}
        error={previewError}
        onClose={() => setPreviewingReport(null)}
      />

      <ReportSuggestionsModal
        isOpen={showSuggestions}
        suggestions={suggestions}
        isLoading={loadingSuggestions}
        onApply={handleApplySuggestion}
        onClose={() => setShowSuggestions(false)}
      />

      <ConfirmationModal
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        message={confirmConfig.message}
        onConfirm={confirmConfig.onConfirm}
        onCancel={() => setConfirmConfig(prev => ({ ...prev, isOpen: false }))}
      />

      <PinToDashboardModal
        key={pinSource ? (pinSource.kind === 'sql' ? pinSource.title : pinSource.report.id) : 'closed'}
        isOpen={!!pinSource}
        dashboardId={dashboardId}
        source={pinSource}
        onClose={() => setPinSource(null)}
        onPinned={(pageName) => {
          setReportsSuccess(`Pinned widget to dashboard page "${pageName}"! Click "Open Visual Dashboard" above to view it.`);
          setReportsError('');
        }}
      />

      {editingWidgetEntry && (
        <WidgetEditorDrawer
          key={`reports-tab-${editingWidgetEntry.widget.id}`}
          isOpen={!!editingWidgetEntry}
          onClose={() => setEditingWidgetEntry(null)}
          dashboardId={dashboardId}
          pageId={editingWidgetEntry.pageId}
          models={models}
          relations={relations}
          currencySymbol={currencySymbol}
          editingWidget={editingWidgetEntry.widget}
          defaultOrder={editingWidgetEntry.pageWidgetCount}
          onSaved={() => {
            queryClient.invalidateQueries({ queryKey: ['dashboard-pages', dashboardId] });
            setReportsSuccess(`Updated "${editingWidgetEntry.widget.title}".`);
            setReportsError('');
          }}
        />
      )}
    </div>
  );
}
