'use client';

import { parseSqlParameterDraft } from '@/lib/sqlParameterDraft';

import React, { useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { loadMeasureRevisions, measureListKey } from '@/lib/semanticMeasures';
import {
  X,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  LineChart,
  PieChart,
  Hash,
  Table as TableIcon,
  AreaChart,
  Sparkles,
  Link2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Wand2
} from 'lucide-react';
import api from '@/lib/api';
import {
  AggFunction,
  DashboardWidgetModel,
  SameLineFilterGroup,
  TimeGrain,
  WidgetFilter,
  WidgetJoin,
  WidgetLayoutConfig,
  WidgetMetric,
  WidgetQueryConfig,
  WidgetQueryResult,
  snapshotLabel,
  WidgetType,
  WidgetVisualConfig,
  safeParseJson
} from '@/lib/biTypes';
import { SchemaFieldMeta, SchemaModelMeta, TableRelationMeta, getApiErrorMessage } from '@/lib/types';
import SameLineFilterGroups from './SameLineFilterGroups';
import WidgetFilterInspector from './WidgetFilterInspector';
import { useTechnicalMode, writeWidgetSqlStudioHandoff } from '@/lib/technicalMode';

interface WidgetEditorDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  dashboardId: string;
  pageId: string;
  models: SchemaModelMeta[];
  relations: TableRelationMeta[];
  currencySymbol?: string;
  editingWidget: DashboardWidgetModel | null;
  filterContext?: { slicers: WidgetFilter[]; crossFilters: WidgetFilter[] };
  defaultOrder: number;
  onSaved: () => void;
}

interface JoinedDimOption {
  value: string; // "joined:relIdx:targetTable:targetField"
  label: string;
  table: string;
  field: string;
  joins: WidgetJoin[];
}

const STYLE_OPTIONS: Array<{ type: WidgetType; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { type: 'kpi', label: 'KPI Card', icon: Hash },
  { type: 'bar', label: 'Bar Chart', icon: BarChart3 },
  { type: 'line', label: 'Line Chart', icon: LineChart },
  { type: 'area', label: 'Area Chart', icon: AreaChart },
  { type: 'donut', label: 'Donut', icon: PieChart },
  { type: 'table', label: 'Table', icon: TableIcon }
];

const QUERY_PANELS = [
  { id: 'visual', label: 'Visual fields' },
  { id: 'definition', label: 'Query definition' },
  { id: 'sql', label: 'Generated SQL' }
] as const;

type QueryPanel = typeof QUERY_PANELS[number]['id'];

const CURRENCY_SYM_MAP: Record<string, string> = {
  '₹': 'INR',
  RS: 'INR',
  'RS.': 'INR',
  '$': 'USD',
  US$: 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY'
};

function resolveDefaultIsoCurrency(currencySymbol?: string): string {
  const sym = (currencySymbol || '').trim();
  if (!sym) return '';
  const upper = sym.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  return CURRENCY_SYM_MAP[sym] || CURRENCY_SYM_MAP[upper] || '';
}

function isCurrencyColName(name: string): boolean {
  return /^(currency|currencycode|currencyiso|isocurrency|isocurrencycode|currencyiso4217)$/i.test(name.replace(/_/g, ''));
}

interface AiWidgetEditResponse {
  proposal: {
    title: string;
    subtitle: string;
    explanation: string;
    warning?: string;
    type: WidgetType;
    layout: { colSpan: number; height: 'sm' | 'md' | 'lg' };
    queryConfig: WidgetQueryConfig;
    visualConfig: WidgetVisualConfig;
  };
  result: WidgetQueryResult;
  providerUsed: string;
  aiExternalConsent: boolean;
  llmCached?: boolean;
  fallbackReason?: string;
}

function buildStateFromWidgetConfig(
  widgetType: WidgetType,
  widgetTitle: string,
  widgetSubtitle: string,
  q: WidgetQueryConfig,
  l: { colSpan?: number; height?: 'sm' | 'md' | 'lg' },
  v: WidgetVisualConfig,
  models: SchemaModelMeta[]
) {
  const firstModel = models[0];
  const baseM = models.find(m => m.name === q.baseTable) || firstModel;
  const firstField = baseM?.fields?.[0];
  const defaultMetric = baseM?.fields.find(f => f.semanticRole === 'metric') || firstField;
  const primaryM = q.metrics?.[0];
  const primaryD = q.dimensions?.[0];

  let dimSpec = '';
  if (primaryD) {
    dimSpec =
      primaryD.table === q.baseTable
        ? `direct:${primaryD.field}`
        : `joined:${primaryD.table}:${primaryD.field}`;
  }

  let sortMode: 'metric_desc' | 'metric_asc' | 'dim_asc' = 'metric_desc';
  if (q.sortBy && primaryD && q.sortBy === primaryD.key) {
    sortMode = 'dim_asc';
  } else if (q.sortOrder === 'ASC' && q.sortBy === primaryM?.key) {
    sortMode = 'metric_asc';
  }

  return {
    type: widgetType,
    title: widgetTitle,
    subtitle: widgetSubtitle,
    customSql: q.customSql || '',
    rawQueryConfig: q,
    baseTable: q.baseTable || firstModel?.name || '',
    metricFn: (primaryM?.function || 'COUNT') as AggFunction,
    metricField: primaryM?.field || defaultMetric?.name || '',
    metricExpressionOp: (primaryM?.expression?.op || 'none') as 'none' | 'sub' | 'add',
    metricExpressionRightField: primaryM?.expression?.rightField || '',
    preAggregateJoin: Boolean(q.joins?.some(j => j.preAggregate)),
    dimSpec,
    timeGrain: (primaryD?.timeGrain && primaryD.timeGrain !== 'none' ? primaryD.timeGrain : 'month') as TimeGrain,
    format: (v.format || primaryM?.format || 'default') as 'default' | 'number' | 'currency' | 'percent',
    colSpan: l.colSpan || 6,
    height: (l.height || 'md') as 'sm' | 'md' | 'lg',
    limit: q.limit || 10,
    sortMode,
    tableFields: (q.dimensions || []).filter(d => d.table === q.baseTable).map(d => d.field)
  };
}

function buildInitialState(
  editingWidget: DashboardWidgetModel | null,
  models: SchemaModelMeta[]
) {
  const firstModel = models[0];
  const firstField = firstModel?.fields?.[0];
  const defaultMetric =
    firstModel?.fields.find(f => f.semanticRole === 'metric') || firstField;

  if (!editingWidget) {
    return {
      type: 'bar' as WidgetType,
      title: 'New Chart',
      subtitle: '',
      customSql: '',
      rawQueryConfig: null as WidgetQueryConfig | null,
      baseTable: firstModel?.name || '',
      metricFn: (defaultMetric?.semanticRole === 'metric' ? 'SUM' : 'COUNT') as AggFunction,
      metricField: defaultMetric?.name || '',
      metricExpressionOp: 'none' as 'none' | 'sub' | 'add',
      metricExpressionRightField: '',
      preAggregateJoin: false,
      dimSpec: '',
      timeGrain: 'month' as TimeGrain,
      format: (defaultMetric?.displayFormat || 'default') as 'default' | 'number' | 'currency' | 'percent',
      colSpan: 6,
      height: 'md' as 'sm' | 'md' | 'lg',
      limit: 10,
      sortMode: 'metric_desc' as 'metric_desc' | 'metric_asc' | 'dim_asc',
      tableFields: firstModel?.fields.filter(f => f.semanticRole !== 'id').slice(0, 4).map(f => f.name) || []
    };
  }

  const q = safeParseJson<WidgetQueryConfig>(editingWidget.queryConfigJson, { baseTable: firstModel?.name || '' });
  const l = safeParseJson<WidgetLayoutConfig>(editingWidget.layoutJson, { colSpan: 6, height: 'md', order: 0 });
  const v = safeParseJson<WidgetVisualConfig>(editingWidget.visualConfigJson, {});
  return buildStateFromWidgetConfig(
    editingWidget.type,
    editingWidget.title,
    editingWidget.subtitle || '',
    q,
    l,
    v,
    models
  );
}

export default function WidgetEditorDrawer({
  isOpen,
  onClose,
  dashboardId,
  pageId,
  models,
  relations,
  currencySymbol = '$',
  editingWidget,
  filterContext,
  defaultOrder,
  onSaved
}: WidgetEditorDrawerProps) {
  const queryClient = useQueryClient();
  const queryPanelId = useId();
  const editorBody = useRef<HTMLDivElement>(null);
  const queryBaseline = useRef<string | null>(null);
  const initial = useMemo(() => buildInitialState(editingWidget, models), [editingWidget, models]);
  const defaultIsoCurrency = useMemo(() => resolveDefaultIsoCurrency(currencySymbol), [currencySymbol]);

  const [baselineQueryConfig, setBaselineQueryConfig] = useState<WidgetQueryConfig | null>(initial.rawQueryConfig);
  const [baselineShape, setBaselineShape] = useState(initial);

  const initialInheritedCurrency = useMemo(() => {
    if (initial.rawQueryConfig?.currencyCode) return initial.rawQueryConfig.currencyCode;
    if (initial.rawQueryConfig?.measureRevisionId || !defaultIsoCurrency) return '';
    if (initial.format !== 'currency') return '';
    const dimField = initial.dimSpec.split(':').pop() || '';
    if (isCurrencyColName(dimField)) return '';
    return defaultIsoCurrency;
  }, [initial, defaultIsoCurrency]);

  const [type, setType] = useState<WidgetType>(initial.type);
  const [title, setTitle] = useState(initial.title);
  const [subtitle, setSubtitle] = useState(initial.subtitle);
  const [customSql, setCustomSql] = useState(initial.customSql);
  const [sqlTemplateRevisionId, setSqlTemplateRevisionId] = useState(initial.rawQueryConfig?.sqlTemplateRevisionId);
  const [sqlBindings, setSqlBindings] = useState(JSON.stringify(initial.rawQueryConfig?.sqlFilterBindings ?? [], null, 2));
  const [sqlParameters, setSqlParameters] = useState(JSON.stringify(initial.rawQueryConfig?.sqlParameters ?? [], null, 2));
  const isCustomSqlWidget = !!initial.customSql;
  const hasQueryPanels = !isCustomSqlWidget;
  const [queryPanel, setQueryPanel] = useState<QueryPanel>('visual');
  const [focusedTab, setFocusedTab] = useState<QueryPanel>('visual');
  const [technicalMode] = useTechnicalMode();
  const [advancedOverride, setAdvancedOverride] = useState<boolean | null>(null);
  const showAdvancedOptions = advancedOverride ?? technicalMode;
  const [copiedSql, setCopiedSql] = useState(false);
  const [valueField, setValueField] = useState(initial.rawQueryConfig?.valueField || '');
  const [labelField, setLabelField] = useState(initial.rawQueryConfig?.labelField || '');
  const [currencyCode, setCurrencyCode] = useState(initialInheritedCurrency);
  const [measureRevisionId, setMeasureRevisionId] = useState(initial.rawQueryConfig?.measureRevisionId || '');
  const [dailyInventoryTrend, setDailyInventoryTrend] = useState(initial.rawQueryConfig?.dimensions?.[0]?.timeGrain === 'day');
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiFeedback, setAiFeedback] = useState<{ explanation: string; provider: string; warning?: string; resultCount?: number } | null>(null);
  const { data: measureRevisions } = useQuery({
    queryKey: measureListKey(dashboardId), queryFn: ({ signal }) => loadMeasureRevisions(dashboardId, signal),
    enabled: !isCustomSqlWidget, retry: false
  });
  const [queryText, setQueryText] = useState<string | null>(null);
  const [baseTable, setBaseTable] = useState(initial.baseTable);
  const [metricFn, setMetricFn] = useState<AggFunction>(initial.metricFn);
  const [metricField, setMetricField] = useState(initial.metricField);
  const [metricExpressionOp, setMetricExpressionOp] = useState<'none' | 'sub' | 'add'>(initial.metricExpressionOp);
  const [metricExpressionRightField, setMetricExpressionRightField] = useState(initial.metricExpressionRightField);
  const [preAggregateJoin, setPreAggregateJoin] = useState(initial.preAggregateJoin);
  const [dimSpec, setDimSpec] = useState(initial.dimSpec);
  const [timeGrain, setTimeGrain] = useState<TimeGrain>(initial.timeGrain);
  const [format, setFormat] = useState<'default' | 'number' | 'currency' | 'percent'>(initial.format);
  const [colSpan, setColSpan] = useState<number>(initial.colSpan);
  const [height, setHeight] = useState<'sm' | 'md' | 'lg'>(initial.height);
  const [limit, setLimit] = useState<number>(initial.limit);
  const [sortMode, setSortMode] = useState<'metric_desc' | 'metric_asc' | 'dim_asc'>(initial.sortMode);
  const [tableFields, setTableFields] = useState<string[]>(initial.tableFields);
  const [sameLineFilterGroups, setSameLineFilterGroups] = useState<SameLineFilterGroup[]>(
    initial.rawQueryConfig?.sameLineFilterGroups ?? []
  );
  const [error, setError] = useState('');

  // Inline orphan ID linker state
  const [quickLinkTarget, setQuickLinkTarget] = useState('');

  const activeModel = useMemo(
    () => models.find(m => m.name === baseTable) || models[0],
    [models, baseTable]
  );

  const visibleFields = useMemo(
    () => (activeModel?.fields || []).filter(f => f.isVisible),
    [activeModel]
  );

  const rankedMetricFields = useMemo(() => {
    return [...visibleFields].sort((a, b) => {
      const aScore = a.semanticRole === 'metric' ? 2 : a.isPrimaryKey ? 1 : 0;
      const bScore = b.semanticRole === 'metric' ? 2 : b.isPrimaryKey ? 1 : 0;
      return bScore - aScore;
    });
  }, [visibleFields]);

  // Build auto-joined dimension options from TableRelations (1-hop & 2-hop)
  const joinedDimOptions = useMemo<JoinedDimOption[]>(() => {
    if (!activeModel) return [];
    const opts: JoinedDimOption[] = [];
    const seen = new Set<string>();
    const modelsMap = new Map(models.map(m => [m.name, m]));

    const hop1 = relations.filter(r => r.fromTable === activeModel.name);
    for (const r1 of hop1) {
      const t1 = modelsMap.get(r1.toTable);
      if (!t1) continue;
      for (const f of t1.fields.filter(fl => fl.isVisible && fl.semanticRole === 'dimension' && !fl.isPrimaryKey)) {
        const key = `${t1.name}:${f.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        opts.push({
          value: `joined:${key}`,
          label: `${t1.displayName} → ${f.displayName}`,
          table: t1.name,
          field: f.name,
          joins: [
            {
              type: 'LEFT',
              fromTable: activeModel.name,
              fromColumn: r1.fromColumn,
              relatedTable: t1.name,
              toColumn: r1.toColumn
            }
          ]
        });
      }

      const hop2 = relations.filter(r => r.fromTable === t1.name && r.toTable !== activeModel.name);
      for (const r2 of hop2) {
        const t2 = modelsMap.get(r2.toTable);
        if (!t2) continue;
        for (const f of t2.fields.filter(fl => fl.isVisible && fl.semanticRole === 'dimension' && !fl.isPrimaryKey)) {
          const key = `${t2.name}:${f.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          opts.push({
            value: `joined:${key}`,
            label: `${t2.displayName} → ${f.displayName}`,
            table: t2.name,
            field: f.name,
            joins: [
              {
                type: 'LEFT',
                fromTable: activeModel.name,
                fromColumn: r1.fromColumn,
                relatedTable: t1.name,
                toColumn: r1.toColumn
              },
              {
                type: 'LEFT',
                fromTable: t1.name,
                fromColumn: r2.fromColumn,
                relatedTable: t2.name,
                toColumn: r2.toColumn
              }
            ]
          });
        }
      }
    }
    return opts;
  }, [activeModel, models, relations]);

  const useSavedQueryShape = type === baselineShape.type && baseTable === baselineShape.baseTable &&
    metricFn === baselineShape.metricFn && metricField === baselineShape.metricField &&
    metricExpressionOp === baselineShape.metricExpressionOp && metricExpressionRightField === baselineShape.metricExpressionRightField &&
    preAggregateJoin === baselineShape.preAggregateJoin &&
    dimSpec === baselineShape.dimSpec && timeGrain === baselineShape.timeGrain &&
    limit === baselineShape.limit && sortMode === baselineShape.sortMode && tableFields === baselineShape.tableFields;
  const selectedJoinedDimension = joinedDimOptions.find(option => option.value === dimSpec);
  const widgetJoins = baselineQueryConfig && useSavedQueryShape
    ? baselineQueryConfig.joins
    : type !== 'kpi' && type !== 'table' ? selectedJoinedDimension?.joins : undefined;
  const joinedTables = new Set([baseTable, ...(widgetJoins ?? []).map(join => join.relatedTable)]);
  const previewFilters = filterContext && {
    slicers: filterContext.slicers,
    crossFilters: filterContext.crossFilters.filter(filter => filter.sourceWidgetId !== editingWidget?.id)
  };
  const previewHasFilters = !!(previewFilters?.slicers.length || previewFilters?.crossFilters.length);

  const selectedDirectField: SchemaFieldMeta | undefined = useMemo(() => {
    if (!dimSpec.startsWith('direct:')) return undefined;
    const fName = dimSpec.slice('direct:'.length);
    return visibleFields.find(f => f.name === fName);
  }, [dimSpec, visibleFields]);

  const isSelectedDimDate = selectedDirectField?.semanticRole === 'date';
  const isOrphanIdField =
    !!selectedDirectField &&
    !selectedDirectField.isPrimaryKey &&
    selectedDirectField.semanticRole === 'id' &&
    !relations.some(r => r.fromTable === baseTable && r.fromColumn === selectedDirectField.name);

  const handleTableChange = (nextTable: string) => {
    setBaseTable(nextTable);
    setMeasureRevisionId('');
    const m = models.find(mod => mod.name === nextTable);
    const mFields = m?.fields.filter(f => f.isVisible) || [];
    const bestMetric = mFields.find(f => f.semanticRole === 'metric') || mFields[0];
    setMetricField(bestMetric?.name || '');
    setMetricFn(bestMetric?.semanticRole === 'metric' ? 'SUM' : 'COUNT');
    setMetricExpressionOp('none');
    setMetricExpressionRightField('');
    setPreAggregateJoin(false);
    const bestDim = mFields.find(f => f.semanticRole === 'dimension' || f.semanticRole === 'date');
    setDimSpec(bestDim ? `direct:${bestDim.name}` : '');
    if (bestMetric?.displayFormat === 'currency') {
      setFormat('currency');
      if (!currencyCode && defaultIsoCurrency && (!bestDim || !isCurrencyColName(bestDim.name))) {
        setCurrencyCode(defaultIsoCurrency);
      }
    }
    setTableFields(mFields.filter(f => f.semanticRole !== 'id').slice(0, 4).map(f => f.name));
  };

  const quickLinkMutation = useMutation({
    mutationFn: async () => {
      if (!selectedDirectField || !quickLinkTarget) return;
      const targetModel = models.find(m => m.name === quickLinkTarget);
      const targetPk = targetModel?.fields.find(f => f.isPrimaryKey) || targetModel?.fields[0];
      if (!targetModel || !targetPk) throw new Error('Target table has no primary key');

      await api.post(`/relations/${dashboardId}`, {
        fromTable: baseTable,
        fromColumn: selectedDirectField.name,
        toTable: targetModel.name,
        toColumn: targetPk.name
      });

      const labelField =
        targetModel.fields.find(f => f.isVisible && f.semanticRole === 'dimension' && !f.isPrimaryKey) ||
        targetPk;
      return { targetTable: targetModel.name, labelField: labelField.name };
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['dashboard', dashboardId] });
      queryClient.invalidateQueries({ queryKey: ['relations', dashboardId] });
      if (res) {
        setDimSpec(`joined:${res.targetTable}:${res.labelField}`);
      }
      setQuickLinkTarget('');
      setError('');
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to link tables'));
    }
  });

  const buildQueryConfig = (): WidgetQueryConfig => {
    const saved = baselineQueryConfig;
    const declaredCode = currencyCode.trim() || undefined;
    if (isCustomSqlWidget && saved) {
      if (!customSql.trim()) throw new Error('Enter a read-only SQL query.');
      let sqlFilterBindings: WidgetQueryConfig['sqlFilterBindings'];
      try {
        const bindings: unknown = JSON.parse(sqlBindings);
        if (!Array.isArray(bindings)) throw new Error();
        sqlFilterBindings = type === 'kpi' ? undefined : bindings;
      } catch {
        throw new Error('Enter SQL filter bindings as a JSON array.');
      }
      const value = valueField.trim() || undefined;
      if (type === 'kpi' && !value) throw new Error('Enter the SQL result alias for this KPI value.');
      const label = labelField.trim() || undefined;
      const chart = type !== 'kpi' && type !== 'table';
      const metric: WidgetMetric = saved.metrics?.[0] || { key: 'metric_val', table: 'custom_sql', field: 'value', function: 'NONE' };
      const dimension = saved.dimensions?.[0] || { key: 'group_key', table: 'custom_sql', field: 'category' };
      return {
        ...saved,
        currencyCode: declaredCode,
        customSql: customSql.trim(),
        sqlTemplateRevisionId,
        sqlFilterBindings,
        sqlParameters: parseSqlParameterDraft(sqlParameters),
        metrics: type === 'table' ? [] : [{ ...metric, field: value || metric.field }],
        dimensions: chart ? [{ ...dimension, field: label || dimension.field }] : [],
        valueField: type === 'table' ? undefined : value,
        labelField: chart ? label : undefined,
        limit: type === initial.type && limit === initial.limit ? saved.limit : type === 'kpi' ? 1 : limit
      };
    }
    if (queryText !== null) {
      let draft: unknown;
      try {
        draft = JSON.parse(queryText);
      } catch {
        throw new Error('The structured query must be valid JSON.');
      }
      if (!draft || typeof draft !== 'object' || Array.isArray(draft) || 'customSql' in draft) {
        throw new Error('Enter a structured query object. SQL widgets use the SQL editor.');
      }
      return draft as WidgetQueryConfig;
    }

    if (!baseTable) throw new Error('Please choose a data table');
    const filterGroups = sameLineFilterGroups.length ? sameLineFilterGroups : undefined;
    const reviewedInventory = measureRevisions?.find(revision => revision.id === measureRevisionId)?.definition;
    if (type !== 'kpi' && dailyInventoryTrend && reviewedInventory?.rollingSnapshot && reviewedInventory.dateField) {
      return {
        baseTable, measureRevisionId, filters: saved?.filters, joins: saved?.joins,
        sameLineFilterGroups: filterGroups, filterPathBindings: saved?.filterPathBindings,
        dimensions: [{ key: 'group_key', table: baseTable, field: reviewedInventory.dateField, timeGrain: 'day' }]
      };
    }
    if (saved && useSavedQueryShape && (!reviewedInventory?.rollingSnapshot || saved.dimensions?.[0]?.timeGrain !== 'day')) {
      return {
        ...saved, currencyCode: declaredCode, limit: limit === baselineShape.limit ? saved.limit : limit,
        sameLineFilterGroups: filterGroups, measureRevisionId: measureRevisionId || undefined
      };
    }

    let queryConfig: WidgetQueryConfig;
    if (type === 'table') {
      const chosenFields = tableFields.length > 0 ? tableFields : visibleFields.slice(0, 4).map(f => f.name);
      queryConfig = {
        baseTable,
        dimensions: chosenFields.map(f => ({
          key: `col_${f}`,
          table: baseTable,
          field: f,
          label: visibleFields.find(vf => vf.name === f)?.displayName || f
        })),
        metrics: [],
        limit: limit || 25
      };
    } else {
      const selectedMetricMeta = visibleFields.find(f => f.name === metricField);
      const metricKey = 'metric_val';
      const metricObj: WidgetMetric = {
        key: metricKey,
        table: baseTable,
        field: metricField || visibleFields[0]?.name || 'id',
        label: selectedMetricMeta?.displayName || metricField,
        function: metricFn,
        format,
        ...(!measureRevisionId &&
        metricExpressionOp !== 'none' &&
        metricExpressionRightField &&
        ['SUM', 'AVG', 'MIN', 'MAX'].includes(metricFn)
          ? { expression: { op: metricExpressionOp, rightField: metricExpressionRightField } }
          : {})
      };

      let joins: WidgetJoin[] = [];
      const dimensions: WidgetQueryConfig['dimensions'] = [];

      if (type !== 'kpi') {
        if (dimSpec.startsWith('direct:')) {
          const fName = dimSpec.slice('direct:'.length);
          const fMeta = visibleFields.find(f => f.name === fName);
          dimensions.push({
            key: 'group_key',
            table: baseTable,
            field: fName,
            label: fMeta?.displayName || fName,
            timeGrain: fMeta?.semanticRole === 'date' ? timeGrain : 'none'
          });
        } else if (dimSpec.startsWith('joined:')) {
          const opt = selectedJoinedDimension;
          if (opt) {
            joins = opt.joins.map((j, idx) =>
              preAggregateJoin && idx === 0 ? { ...j, preAggregate: true } : j
            );
            dimensions.push({
              key: 'group_key',
              table: opt.table,
              field: opt.field,
              label: opt.label
            });
          }
        }
        if (dimensions.length === 0) {
          throw new Error('Please select a "Group By" column for this chart');
        }
      }

      const dateFieldMeta = visibleFields.find(f => f.semanticRole === 'date');
      queryConfig = {
        baseTable,
        joins,
        dimensions,
        metrics: [metricObj],
        limit: type === 'kpi' ? 1 : limit,
        ...(type === 'kpi' && dateFieldMeta
          ? { dateField: { table: baseTable, field: dateFieldMeta.name } }
          : {}),
        ...(type !== 'kpi' && sortMode === 'dim_asc' && dimensions[0]
          ? { sortBy: dimensions[0].key, sortOrder: 'ASC' }
          : type !== 'kpi' && sortMode === 'metric_asc'
            ? { sortBy: metricKey, sortOrder: 'ASC' }
            : type !== 'kpi'
              ? { sortBy: metricKey, sortOrder: 'DESC' }
              : {})
      };
    }

    if (saved?.baseTable === baseTable) {
      queryConfig.filters = saved.filters;
      queryConfig.dateField ??= saved.dateField;
    }
    return {
      ...queryConfig, currencyCode: declaredCode, sameLineFilterGroups: filterGroups,
      measureRevisionId: type === 'table' ? undefined : measureRevisionId || undefined,
      filterPathBindings: saved?.filterPathBindings,
      drillHierarchy: saved?.drillHierarchy
    };
  };

  const aiEditMutation = useMutation({
    mutationFn: async (promptText: string) => {
      let currentQuery: WidgetQueryConfig;
      try {
        currentQuery = buildQueryConfig();
      } catch {
        currentQuery = baselineQueryConfig || { baseTable: baseTable || models[0]?.name || '' };
      }
      const res = await api.post<AiWidgetEditResponse>('/ai/edit-widget', {
        dashboardId,
        instruction: promptText,
        currentWidget: {
          title: title.trim() || undefined,
          subtitle: subtitle.trim() || undefined,
          type,
          layout: { colSpan, height },
          queryConfig: currentQuery,
          visualConfig: { format, currencySymbol }
        }
      });
      return res.data;
    },
    onSuccess: (res) => {
      const p = res.proposal;
      const nextState = buildStateFromWidgetConfig(
        p.type,
        p.title,
        p.subtitle || '',
        p.queryConfig,
        p.layout,
        p.visualConfig,
        models
      );
      setBaselineQueryConfig(p.queryConfig);
      setBaselineShape(nextState);
      setType(nextState.type);
      setTitle(nextState.title);
      setSubtitle(nextState.subtitle);
      setBaseTable(nextState.baseTable);
      setMetricFn(nextState.metricFn);
      setMetricField(nextState.metricField);
      setMetricExpressionOp(nextState.metricExpressionOp);
      setMetricExpressionRightField(nextState.metricExpressionRightField);
      setPreAggregateJoin(nextState.preAggregateJoin);
      setDimSpec(nextState.dimSpec);
      setTimeGrain(nextState.timeGrain);
      setFormat(nextState.format);
      setColSpan(nextState.colSpan);
      setHeight(nextState.height);
      setLimit(nextState.limit);
      setSortMode(nextState.sortMode);
      setTableFields(nextState.tableFields);
      setCurrencyCode(p.queryConfig.currencyCode || (nextState.format === 'currency' ? defaultIsoCurrency : ''));
      setSameLineFilterGroups(p.queryConfig.sameLineFilterGroups ?? []);
      setMeasureRevisionId(p.queryConfig.measureRevisionId || '');
      if (queryText !== null) {
        const formatted = JSON.stringify(p.queryConfig, null, 2);
        queryBaseline.current = formatted;
        setQueryText(formatted);
      }
      setError('');
      setAiInstruction('');
      setAiFeedback({
        explanation: p.explanation,
        provider: res.providerUsed,
        warning: p.warning || res.fallbackReason,
        resultCount: res.result?.data?.length ?? 0
      });
      preview.reset();
      sqlPreview.reset();
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'AI could not update this widget. Try rephrasing your change.'));
    }
  });

  const preview = useMutation({
    mutationFn: async () => {
      const queryConfig = buildQueryConfig();
      return api.post<WidgetQueryResult>('/widgets/preview', {
        dashboardId, queryConfig, presentation: { widgetType: type, format },
        runtime: { ...(previewHasFilters ? previewFilters : {}), limit: Math.min(5, queryConfig.limit ?? 5) }
      }).then(response => response.data);
    }
  });

  const sqlPreview = useMutation({
    mutationFn: async () => {
      const result = await api.post<{ sql: string; parameters: unknown[]; unappliedFilters: string[] }>(
        '/widgets/preview/sql',
        { dashboardId, queryConfig: buildQueryConfig(), presentation: { widgetType: type, format }, runtime: previewFilters }
      );
      return result.data;
    }
  });

  const selectQueryPanel = (panel: QueryPanel) => {
    if (panel === queryPanel) return;
    if (panel === 'visual' && queryText !== null) {
      if (queryText !== queryBaseline.current &&
        !window.confirm('Discard edits to the query definition and return to visual fields?')) return;
      setQueryText(null);
      queryBaseline.current = null;
      preview.reset();
    }
    if (panel === 'definition' && queryText === null) {
      try {
        const definition = JSON.stringify(buildQueryConfig(), null, 2);
        queryBaseline.current = definition;
        setQueryText(definition);
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Could not open the query definition.');
        editorBody.current?.scrollTo({ top: 0 });
        return;
      }
    }
    setError('');
    setQueryPanel(panel);
    setFocusedTab(panel);
    editorBody.current?.scrollTo({ top: 0 });
    if (panel === 'sql') sqlPreview.mutate();
    else sqlPreview.reset();
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const queryConfig = buildQueryConfig();
      const existingLayout = editingWidget
        ? safeParseJson<WidgetLayoutConfig>(editingWidget.layoutJson, { colSpan: 6, order: defaultOrder })
        : { colSpan, order: defaultOrder };
      const existingVisual = safeParseJson<WidgetVisualConfig>(editingWidget?.visualConfigJson, {});

      const payload = {
        title: title.trim() || 'Untitled Widget',
        subtitle: subtitle.trim() || null,
        type,
        layout: {
          colSpan,
          height,
          order: existingLayout.order ?? defaultOrder
        },
        queryConfig,
        visualConfig: {
          ...existingVisual,
          format,
          currencySymbol,
          showLegend: existingVisual.showLegend ?? true,
          orientation: type === initial.type && colSpan === initial.colSpan && existingVisual.orientation
            ? existingVisual.orientation : type === 'bar' && colSpan <= 6 ? 'horizontal' : 'vertical',
          allowTimeGrainToggle: !!queryConfig.dimensions?.some(dim => dim.timeGrain && dim.timeGrain !== 'none')
        }
      };

      if (editingWidget) {
        return api.put(`/pages/widgets/${editingWidget.id}`, payload);
      }
      return api.post(`/pages/${pageId}/widgets`, payload);
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, err instanceof Error ? err.message : 'Failed to save widget'));
      editorBody.current?.scrollTo({ top: 0 });
    }
  });

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-scrim/40 backdrop-blur-xs">
      <div className="bg-card-bg w-full max-w-xl h-full shadow-2xl border-l border-card-border flex flex-col">
        <div className="px-6 py-4 border-b border-card-border flex items-center justify-between gap-3 bg-surface-subtle">
          <div className="min-w-0">
            <h2 className="text-base font-black text-text-main">
              {editingWidget ? 'Edit widget' : 'Add widget'}
            </h2>
            <p className="text-xs text-text-muted truncate">{title || 'Configure the visual and its data query.'}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {hasQueryPanels && (
              <button
                type="button"
                aria-expanded={showAdvancedOptions}
                onClick={() => {
                  const next = !showAdvancedOptions;
                  if (!next && queryPanel !== 'visual') selectQueryPanel('visual');
                  setAdvancedOverride(next);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors cursor-pointer ${
                  showAdvancedOptions
                    ? 'border-accent-line bg-accent-soft text-accent-ink'
                    : 'border-card-border bg-card-bg text-text-muted hover:text-text-main hover:bg-surface-hover'
                }`}
              >
                {showAdvancedOptions ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                {showAdvancedOptions ? 'Hide SQL & Advanced' : 'SQL & Advanced'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close widget editor"
              className="p-1.5 rounded-lg text-text-muted hover:text-text-main hover:bg-surface-hover/60 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {hasQueryPanels && showAdvancedOptions && (
          <div
            role="tablist"
            aria-label="Widget editor views"
            className="flex shrink-0 flex-wrap items-center gap-2 border-b border-card-border bg-card-bg px-6"
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(queryPanel);
            }}
            onKeyDown={event => {
              const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
              if (!keys.includes(event.key)) return;
              const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
              const index = tabs.findIndex(tab => tab === event.target);
              const step = event.key === 'ArrowLeft' ? -1 : 1;
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + step + tabs.length) % tabs.length;
              event.preventDefault();
              tabs[next]?.focus();
            }}
          >
            {QUERY_PANELS.map(panel => (
              <button
                key={panel.id}
                id={`${queryPanelId}-tab-${panel.id}`}
                type="button"
                role="tab"
                aria-selected={queryPanel === panel.id}
                aria-controls={`${queryPanelId}-panel-${panel.id}`}
                tabIndex={focusedTab === panel.id ? 0 : -1}
                onFocus={() => setFocusedTab(panel.id)}
                onClick={() => selectQueryPanel(panel.id)}
                className="shrink-0 cursor-pointer whitespace-nowrap border-b-2 border-transparent px-2.5 py-2.5 text-xs font-bold text-text-muted hover:bg-surface-subtle hover:text-text-main active:bg-accent-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus aria-selected:border-accent aria-selected:text-accent-ink"
              >
                {panel.label}
              </button>
            ))}
          </div>
        )}

        <div ref={editorBody} className="p-6 overflow-y-auto flex-1 space-y-5" onChangeCapture={() => {
          if (preview.data || preview.error || preview.isPending) preview.reset();
          if (!sqlPreview.isIdle) sqlPreview.reset();
        }}>
          {error && (
            <div role="alert" className="bg-danger-soft border border-danger-line text-danger-ink text-xs p-3 rounded-xl flex items-start gap-2">
              <AlertCircle className="h-4 w-4 text-danger shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div
            id={hasQueryPanels ? `${queryPanelId}-panel-visual` : undefined}
            role={hasQueryPanels ? 'tabpanel' : undefined}
            aria-labelledby={hasQueryPanels ? `${queryPanelId}-tab-visual` : undefined}
            hidden={queryPanel !== 'visual'}
            className="space-y-5"
          >
          {!isCustomSqlWidget && (
            <div className="rounded-xl border border-accent-line bg-accent-soft p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-accent-ink">
                  <Sparkles className="h-3.5 w-3.5 text-accent" />
                  AI Widget Assistant
                </span>
                <span className="text-[11px] font-medium text-text-muted">
                  Ask AI to filter, change style, or fix currency
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={aiInstruction}
                  onChange={e => setAiInstruction(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && aiInstruction.trim().length >= 2 && !aiEditMutation.isPending) {
                      e.preventDefault();
                      aiEditMutation.mutate(aiInstruction.trim());
                    }
                  }}
                  placeholder="e.g. Filter to paid, use INR, show monthly trend..."
                  aria-label="AI widget edit instruction"
                  className="flex-1 rounded-lg border border-card-border bg-card-bg px-3 py-1.5 text-xs text-text-main placeholder:text-text-muted"
                />
                <button
                  type="button"
                  disabled={aiInstruction.trim().length < 2 || aiEditMutation.isPending}
                  onClick={() => aiEditMutation.mutate(aiInstruction.trim())}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-on-accent hover:bg-accent-hover disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {aiEditMutation.isPending ? <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                  {aiEditMutation.isPending ? 'Updating...' : 'Ask AI'}
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {defaultIsoCurrency && !currencyCode && (
                  <button
                    type="button"
                    disabled={aiEditMutation.isPending}
                    onClick={() => aiEditMutation.mutate(`Fix currency using ${defaultIsoCurrency}`)}
                    className="rounded-full border border-warning-line bg-warning-soft px-2.5 py-0.5 text-[11px] font-semibold text-warning-ink hover:opacity-90 cursor-pointer disabled:opacity-50"
                  >
                    Fix currency ({defaultIsoCurrency})
                  </button>
                )}
                {(['Monthly trend', 'Top 10 bar chart', metricFn === 'SUM' ? 'Show average instead' : 'Switch to KPI'] as const).map(chip => (
                  <button
                    key={chip}
                    type="button"
                    disabled={aiEditMutation.isPending}
                    onClick={() => aiEditMutation.mutate(chip)}
                    className="rounded-full border border-card-border bg-card-bg px-2.5 py-0.5 text-[11px] font-medium text-text-main hover:border-accent-line hover:text-accent-ink cursor-pointer disabled:opacity-50"
                  >
                    {chip}
                  </button>
                ))}
              </div>
              {aiFeedback && (
                <div role="status" className="rounded-lg border border-success-line bg-success-soft px-3 py-2 text-[11px] text-success-ink space-y-0.5">
                  <div className="flex items-center gap-1.5 font-bold">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{aiFeedback.explanation}</span>
                  </div>
                  <div className="text-[10px] opacity-85">
                    Engine: {aiFeedback.provider} • Validated ({aiFeedback.resultCount ?? 0} preview rows). Click Save widget to apply.
                  </div>
                  {aiFeedback.warning && <div className="text-warning-ink font-semibold">{aiFeedback.warning}</div>}
                </div>
              )}
            </div>
          )}

          {/* 1. Chart Style */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider">
              1. Visual Style
            </label>
            <div className="grid grid-cols-3 gap-2">
              {STYLE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = type === opt.type;
                return (
                  <button
                    key={opt.type}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setType(opt.type);
                      preview.reset();
                      sqlPreview.reset();
                      if (opt.type === 'kpi') {
                        setColSpan(3);
                        setHeight('sm');
                      } else if (colSpan === 3) {
                        setColSpan(6);
                        setHeight('md');
                      }
                    }}
                    className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-bold cursor-pointer transition-all ${
                      active
                        ? 'bg-accent-soft border-accent-line text-accent-ink shadow-xs'
                        : 'bg-card-bg border-card-border text-text-muted hover:text-text-main'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Title & Subtitle */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1">
                Title *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-xl border border-card-border px-3 py-2 text-sm"
                placeholder="e.g. Revenue by Room Type"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1">
                Subtitle
              </label>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                className="w-full rounded-xl border border-card-border px-3 py-2 text-sm"
                placeholder="Optional note"
              />
            </div>
          </div>

          {/* 3. Custom SQL or visual data fields */}
          {isCustomSqlWidget ? (
            <div className="space-y-2 p-3.5 rounded-xl bg-surface-subtle border border-accent-line">
              <div className="flex items-center justify-between">
                <label htmlFor="widget-sql" className="text-xs font-bold text-accent-ink">
                  Read-only SQL query
                </label>
              </div>
              <textarea
                id="widget-sql"
                value={customSql}
                onChange={(e) => setCustomSql(e.target.value)}
                readOnly={Boolean(sqlTemplateRevisionId)}
                rows={8}
                spellCheck={false}
                className="w-full rounded-xl border border-card-border bg-inverse text-success-bright font-mono text-xs p-3"
              />
              {type !== 'table' && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="text-xs font-semibold">{type === 'kpi' ? 'Value alias' : 'Value column'}
                    <input value={valueField} onChange={e => setValueField(e.target.value)}
                      required={type === 'kpi'} placeholder={type === 'kpi' ? 'e.g. payment_count' : 'Automatic'}
                      className="mt-1 w-full rounded-lg border border-card-border bg-card-bg px-2 py-1.5" />
                  </label>
                  {type !== 'kpi' && (
                    <label className="text-xs font-semibold">Label column
                      <input value={labelField} onChange={e => setLabelField(e.target.value)}
                        placeholder="Automatic" className="mt-1 w-full rounded-lg border border-card-border bg-card-bg px-2 py-1.5" />
                    </label>
                  )}
                </div>
              )}
              <label className="block text-xs font-semibold">
                Typed SQL parameters
                <textarea name="sqlParameters" value={sqlParameters} onChange={event => setSqlParameters(event.target.value)}
                  rows={3} spellCheck={false} className="mt-1 w-full rounded-lg border border-card-border bg-card-bg p-2 font-mono" />
                <span className="block font-normal text-text-muted">Declare each named slot with a type and defaultValue. To use a slicer, add a binding with its table, field, and part (value, from, or to).</span>
              </label>
              {sqlTemplateRevisionId && <p className="text-xs text-text-muted">
                SQL and defaults are pinned to a template revision.
                {' '}<button type="button" className="underline" onClick={() => setSqlTemplateRevisionId(undefined)}>Detach template</button>
              </p>}
              {type !== 'kpi' && (
                <label className="block text-xs font-semibold">
                  SQL output filter bindings
                  <textarea value={sqlBindings} onChange={event => setSqlBindings(event.target.value)}
                    rows={3} spellCheck={false} className="mt-1 w-full rounded-lg border border-card-border bg-card-bg p-2 font-mono" />
                  <span className="block font-normal text-text-muted">Each binding needs a slicer table and field, an output alias, and a kind of text or date. Filters apply to the rows returned by the SQL.</span>
                </label>
              )}
            </div>
          ) : (
          <>
          {/* 3. Data Table */}
          <div>
            <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1">
              2. Pick Data Table
            </label>
            <select
              value={baseTable}
              onChange={(e) => handleTableChange(e.target.value)}
              className="w-full rounded-xl border border-card-border bg-card-bg px-3 py-2.5 text-sm font-medium"
            >
              {models.map(m => (
                <option key={m.id} value={m.name}>
                  {m.displayName} ({m.name})
                </option>
              ))}
            </select>
          </div>

          {/* 4. Measure or Table Columns */}
          {type === 'table' ? (
            <div className="space-y-2">
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider">
                3. Columns to Show
              </label>
              <div className="grid grid-cols-2 gap-2 max-h-44 overflow-y-auto p-3 border border-card-border rounded-xl bg-surface-subtle">
                {visibleFields.map((f) => {
                  const checked = tableFields.includes(f.name);
                  return (
                    <label key={f.id} className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setTableFields(prev => [...prev, f.name]);
                          } else {
                            setTableFields(prev => prev.filter(x => x !== f.name));
                          }
                        }}
                      />
                      <span className="truncate">{f.displayName}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider">
                3. What to Measure
              </label>
              {(measureRevisionId || measureRevisions?.some(revision => revision.definition.table === baseTable)) && (
                <label className="block text-xs font-semibold text-text-main">
                  Reviewed measure
                  <select className="mt-1 block w-full rounded-xl border border-card-border bg-card-bg px-3 py-2" value={measureRevisionId}
                    onChange={event => {
                      const id = event.target.value;
                      setMeasureRevisionId(id);
                      const measure = measureRevisions?.find(revision => revision.id === id);
                      if (measure) {
                        setMetricFn(measure.definition.function === 'SUM_RATIO' ? 'SUM' : measure.definition.function);
                        setMetricField(measure.definition.field);
                      }
                    }}>
                    <option value="">Configure this widget’s own measure</option>
                    {measureRevisionId && !measureRevisions?.some(revision => revision.id === measureRevisionId) && <option value={measureRevisionId}>Saved measure revision</option>}
                    {measureRevisions?.filter(revision => revision.definition.table === baseTable).map(revision => (
                      <option key={revision.id} value={revision.id}>{revision.name} · v{revision.revision}</option>
                    ))}
                  </select>
                </label>
              )}
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={metricFn}
                  disabled={Boolean(measureRevisionId)}
                  aria-label="Measure aggregation"
                  onChange={(e) => setMetricFn(e.target.value as AggFunction)}
                  className="rounded-xl border border-card-border bg-card-bg px-3 py-2.5 text-xs font-bold"
                >
                  <option value="SUM">Total (Sum)</option>
                  <option value="COUNT">Count of Records</option>
                  <option value="COUNT_DISTINCT">Unique Count</option>
                  <option value="AVG">Average</option>
                  <option value="MAX">Maximum</option>
                  <option value="MIN">Minimum</option>
                </select>
                <select
                  value={metricField}
                  disabled={Boolean(measureRevisionId)}
                  aria-label="Measure source field"
                  onChange={(e) => setMetricField(e.target.value)}
                  className="rounded-xl border border-card-border bg-card-bg px-3 py-2.5 text-xs font-medium"
                >
                  {rankedMetricFields.map(f => (
                    <option key={f.id} value={f.name}>
                      {f.displayName}
                    </option>
                  ))}
                </select>
              </div>
              {showAdvancedOptions && !measureRevisionId && ['SUM', 'AVG', 'MIN', 'MAX'].includes(metricFn) && (
                <div className="rounded-xl border border-card-border bg-surface-subtle p-3 space-y-2">
                  <div className="text-[11px] font-bold text-text-muted">
                    Net / Computed Field Expression (optional)
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      aria-label="Arithmetic adjustment operator"
                      value={metricExpressionOp}
                      onChange={(e) => setMetricExpressionOp(e.target.value as 'none' | 'sub' | 'add')}
                      className="rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs font-semibold text-text-main"
                    >
                      <option value="none">No arithmetic op</option>
                      <option value="sub">Subtract column (-)</option>
                      <option value="add">Add column (+)</option>
                    </select>
                    <select
                      aria-label="Arithmetic adjustment second field"
                      disabled={metricExpressionOp === 'none'}
                      value={metricExpressionRightField}
                      onChange={(e) => setMetricExpressionRightField(e.target.value)}
                      className="rounded-lg border border-card-border bg-card-bg px-2.5 py-1.5 text-xs text-text-main disabled:opacity-50"
                    >
                      <option value="">Choose second column...</option>
                      {rankedMetricFields
                        .filter(f => f.name !== metricField)
                        .map(f => (
                          <option key={f.id} value={f.name}>
                            {f.displayName}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 5. Group By (for non-KPI, non-Table charts) */}
          {type !== 'kpi' && type !== 'table' && (
            <div className="space-y-2.5">
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider">
                4. Group By (X-Axis / Slices)
              </label>
              <select
                value={dimSpec}
                onChange={(e) => setDimSpec(e.target.value)}
                className="w-full rounded-xl border border-card-border bg-card-bg px-3 py-2.5 text-sm font-medium"
              >
                <option value="">-- Choose Grouping Column --</option>
                <optgroup label={`Columns on ${activeModel?.displayName || baseTable}`}>
                  {visibleFields.map(f => (
                    <option key={f.id} value={`direct:${f.name}`}>
                      {f.displayName} {f.semanticRole === 'date' ? '(Date)' : ''}
                    </option>
                  ))}
                </optgroup>
                {joinedDimOptions.length > 0 && (
                  <optgroup label="Linked Tables (Auto-Joined)">
                    {joinedDimOptions.map(opt => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              {showAdvancedOptions && (dimSpec.startsWith('joined:') || Boolean(widgetJoins?.length)) && (
                <label className="flex items-start gap-2 rounded-xl border border-card-border bg-surface-subtle px-3 py-2 text-xs text-text-main cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preAggregateJoin}
                    onChange={(e) => setPreAggregateJoin(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-card-border text-accent"
                  />
                  <span>
                    <span className="font-bold">Pre-aggregate joined table (1:N safe)</span>
                    <span className="block text-[11px] text-text-muted">
                      Summarizes child rows once before joining so 1-to-many rows do not inflate parent totals.
                    </span>
                  </span>
                </label>
              )}

              {isSelectedDimDate && (
                <div className="flex items-center gap-2 pt-1">
                  <span className="text-[11px] font-bold text-text-muted">Time Grouping:</span>
                  {(['day', 'week', 'month', 'quarter', 'year'] as TimeGrain[]).map(g => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setTimeGrain(g)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize cursor-pointer border ${
                        timeGrain === g
                          ? 'bg-accent text-on-accent border-accent'
                          : 'bg-surface-subtle text-text-muted border-card-border'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              )}

              {isOrphanIdField && (
                <div className="bg-warning-soft border border-warning-line rounded-xl p-3.5 space-y-2 text-xs">
                  <div className="flex items-center gap-1.5 font-bold text-warning-ink">
                    <Sparkles className="h-3.5 w-3.5 text-warning" />
                    Showing raw IDs? Link `{selectedDirectField.name}` to show human names:
                  </div>
                  <div className="flex gap-2">
                    <select
                      value={quickLinkTarget}
                      onChange={(e) => setQuickLinkTarget(e.target.value)}
                      className="flex-1 rounded-lg border border-warning-line bg-card-bg px-2.5 py-1.5 text-xs"
                    >
                      <option value="">-- Pick Target Table --</option>
                      {models
                        .filter(m => m.name !== baseTable)
                        .map(m => (
                          <option key={m.id} value={m.name}>
                            {m.displayName}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!quickLinkTarget || quickLinkMutation.isPending}
                      onClick={() => quickLinkMutation.mutate()}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-warning hover:bg-warning-ink text-warning-on font-bold cursor-pointer disabled:opacity-50"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      Link
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          </>
          )}

          {/* 6. Layout & Formatting */}
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-card-border">
            <div>
              <label className="block text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1">
                Number Format
              </label>
              <select
                value={format}
                onChange={(e) => {
                  const nextFmt = e.target.value as 'default' | 'number' | 'currency' | 'percent';
                  setFormat(nextFmt);
                  if (nextFmt === 'currency' && !currencyCode && defaultIsoCurrency && !isCurrencyColName(dimSpec.split(':').pop() || '')) {
                    setCurrencyCode(defaultIsoCurrency);
                  }
                }}
                className="w-full rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-medium"
              >
                <option value="default">Auto</option>
                <option value="currency">Currency</option>
                <option value="number">Number</option>
                <option value="percent">Percent (%)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1">
                Card Width
              </label>
              <select
                value={colSpan}
                onChange={(e) => setColSpan(Number(e.target.value))}
                className="w-full rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-medium"
              >
                <option value={3}>1/4 Width (KPI)</option>
                <option value={4}>1/3 Width</option>
                <option value={6}>1/2 Width</option>
                <option value={8}>2/3 Width</option>
                <option value={9}>3/4 Width</option>
                <option value={12}>Full Width</option>
              </select>
            </div>

            {type !== 'kpi' && (
              <>
                <div>
                  <label className="block text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1">
                    Row Limit (Top-N)
                  </label>
                  <select
                    value={limit}
                    onChange={(e) => setLimit(Number(e.target.value))}
                    className="w-full rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-medium"
                  >
                    <option value={5}>Top 5</option>
                    <option value={10}>Top 10</option>
                    <option value={20}>Top 20</option>
                    <option value={100}>Up to 100</option>
                  </select>
                </div>

                {type !== 'table' && (
                  <div>
                    <label className="block text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1">
                      Sorting
                    </label>
                    <select
                      value={sortMode}
                      onChange={(e) => setSortMode(e.target.value as 'metric_desc' | 'metric_asc' | 'dim_asc')}
                      className="w-full rounded-xl border border-card-border bg-card-bg px-3 py-2 text-xs font-medium"
                    >
                      <option value="metric_desc">Highest First</option>
                      <option value="metric_asc">Lowest First</option>
                      <option value="dim_asc">Chronological / A-Z</option>
                    </select>
                  </div>
                )}
              </>
            )}
          </div>
          {showAdvancedOptions && !isCustomSqlWidget && (
            <SameLineFilterGroups
              groups={sameLineFilterGroups}
              onChange={groups => {
                setSameLineFilterGroups(groups);
                setError('');
                preview.reset();
              }}
              models={models}
              relations={relations}
              joinedTables={joinedTables}
            />
          )}
          {type !== 'kpi' && measureRevisions?.some(revision => revision.id === measureRevisionId && revision.definition.rollingSnapshot) && (
            <label className="flex items-center gap-2 text-xs font-semibold">
              <input type="checkbox" name="dailyInventoryTrend" checked={dailyInventoryTrend} onChange={event => {
                setDailyInventoryTrend(event.target.checked);
                if (!event.target.checked && dimSpec === `direct:${measureRevisions.find(revision => revision.id === measureRevisionId)?.definition.dateField}`) {
                  setDimSpec('');
                }
              }} />
              Plot one inventory snapshot per day
            </label>
          )}
          {!measureRevisionId && (type !== 'table' || format === 'currency') && (
            <label className="block space-y-1 text-xs font-semibold text-text-main">
              <span className="flex items-center justify-between gap-2">
                <span>Currency code (optional)</span>
                {defaultIsoCurrency && !currencyCode && (
                  <button
                    type="button"
                    onClick={() => setCurrencyCode(defaultIsoCurrency)}
                    className="text-[11px] font-bold text-accent-ink hover:underline cursor-pointer"
                  >
                    Use source default ({defaultIsoCurrency})
                  </button>
                )}
              </span>
              <input value={currencyCode} onChange={event => setCurrencyCode(event.target.value.toUpperCase())}
                maxLength={3} placeholder={defaultIsoCurrency ? `e.g. ${defaultIsoCurrency}` : 'e.g. INR'} className="block w-full rounded-lg border border-card-border px-3 py-2"
              />
              <span className="block font-normal text-text-muted">
                {isCustomSqlWidget
                  ? 'Confirm the currency returned by the SQL query. Scope the SQL to that currency first.'
                  : defaultIsoCurrency && currencyCode === defaultIsoCurrency
                    ? `Using Data Source default currency (${defaultIsoCurrency}). Clear only if grouping a bar chart by the source currency column.`
                    : 'For money totals, use one currency or group a bar chart by the source currency column.'}
              </span>
            </label>
          )}
          </div>

          {hasQueryPanels && (
            <section
              id={`${queryPanelId}-panel-definition`}
              role="tabpanel"
              aria-labelledby={`${queryPanelId}-tab-definition`}
              hidden={queryPanel !== 'definition'}
              className="space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={`${queryPanelId}-definition`} className="block text-sm font-semibold text-text-main">
                  Structured query (JSON)
                </label>
                <span className="text-[11px] text-text-muted">Edit filters, joins, or expressions</span>
              </div>
              <p className="rounded-lg border border-card-border bg-surface-subtle px-3 py-2 text-[11px] text-text-muted">
                You can preview in <strong>Generated SQL</strong> or click <strong>{editingWidget ? 'Save widget' : 'Add widget'}</strong> directly without switching back to Visual fields.
              </p>
              <textarea
                id={`${queryPanelId}-definition`}
                value={queryText ?? ''}
                onChange={event => setQueryText(event.target.value)}
                rows={14}
                spellCheck={false}
                className="w-full rounded-xl border border-card-border bg-inverse p-3 font-mono text-xs text-on-inverse focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              />
            </section>
          )}

          {hasQueryPanels && (
            <section
              id={`${queryPanelId}-panel-sql`}
              role="tabpanel"
              aria-labelledby={`${queryPanelId}-tab-sql`}
              aria-busy={sqlPreview.isPending}
              hidden={queryPanel !== 'sql'}
              tabIndex={0}
              className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-text-main">
                  {type === 'kpi' ? 'Main KPI value query' : 'Generated MySQL query'}
                </h3>
                {sqlPreview.data && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(sqlPreview.data?.sql || '');
                        setCopiedSql(true);
                        setTimeout(() => setCopiedSql(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-card-border bg-card-bg px-2.5 py-1 text-[11px] font-bold text-text-main hover:bg-surface-hover cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      {copiedSql ? 'Copied' : 'Copy SQL'}
                    </button>
                    <Link
                      href={`/super-admin/dashboards/${dashboardId}/reports?draft=new&mode=sql`}
                      onClick={() => {
                        if (sqlPreview.data) {
                          writeWidgetSqlStudioHandoff(dashboardId, {
                            title: title || 'Widget SQL',
                            sql: sqlPreview.data.sql,
                            parameters: sqlPreview.data.parameters
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-accent-line bg-accent-soft px-2.5 py-1 text-[11px] font-bold text-accent-ink hover:bg-accent-subtle"
                    >
                      Open in Custom SQL Studio <ExternalLink className="h-3 w-3" />
                    </Link>
                  </div>
                )}
              </div>
              {sqlPreview.isPending && (
                <p className="flex items-center gap-2 text-sm text-text-muted">
                  <Loader2 aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" /> Generating SQL…
                </p>
              )}
              {sqlPreview.error && (
                <>
                  <p role="alert" className="rounded-lg bg-danger-soft p-3 text-sm text-danger-ink">
                    {getApiErrorMessage(sqlPreview.error, sqlPreview.error.message)}
                  </p>
                  <button type="button" onClick={() => sqlPreview.mutate()}
                    className="rounded-lg border border-card-border bg-card-bg px-3 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-soft active:bg-accent-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
                    Retry generating SQL
                  </button>
                </>
              )}
              {sqlPreview.data && (
                <>
                  <p className="text-xs text-text-muted">
                    {previewFilters ? 'Uses the current widget settings and applicable dashboard filters.' : 'Uses the current widget settings.'}
                  </p>
                  {sqlPreview.data.unappliedFilters.length > 0 && (
                    <p className="text-xs text-warning-ink">Filters this KPI could not apply: {sqlPreview.data.unappliedFilters.join(', ')}</p>
                  )}
                  <pre tabIndex={0} aria-label="SQL statement" className="max-h-60 overflow-auto rounded-lg bg-inverse p-3 text-xs text-on-inverse">
                    <code>{sqlPreview.data.sql}</code>
                  </pre>
                  <p className="text-xs font-semibold">Parameters in placeholder order</p>
                  <ol className="list-decimal space-y-1 pl-5 text-xs">
                    {sqlPreview.data.parameters.map((parameter, index) => (
                      <li key={index}><code className="wrap-break-word">{JSON.stringify(parameter)}</code></li>
                    ))}
                  </ol>
                </>
              )}
            </section>
          )}

          {editingWidget && (
            <section className="space-y-2 border-t border-card-border pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={preview.isPending} onClick={() => preview.mutate()}
                  className="inline-flex items-center gap-2 rounded-lg border border-card-border bg-card-bg px-3 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-soft active:bg-accent-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60">
                  {preview.isPending && <Loader2 aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />}
                  {preview.isPending ? 'Running preview…' : 'Preview query'}
                </button>
                <span role="status" className="text-xs text-text-muted">
                  {preview.data && `${preview.data.data.length} preview ${preview.data.data.length === 1 ? 'row' : 'rows'}`}
                </span>
              </div>
              {previewHasFilters && <p className="text-xs text-text-muted">Preview uses the active page filters.</p>}
              {preview.error && (
                <p role="alert" className="text-sm text-danger-ink">
                  {getApiErrorMessage(preview.error, preview.error.message)}
                </p>
              )}
              {!!preview.data?.unappliedFilters?.length && (
                <p role="status" className="text-xs text-warning-ink">Filters not applied: {preview.data.unappliedFilters.join(', ')}</p>
              )}
              {preview.data?.snapshot && <p role="status" className="text-xs text-text-muted">{snapshotLabel(preview.data.snapshot)}</p>}
              {preview.data?.filterContext && <WidgetFilterInspector title={title || 'widget preview'} context={preview.data.filterContext} />}
              {preview.data && (
                <div className="overflow-x-auto">
                  {preview.data.data.length > 0 && (
                    <table className="w-full text-left text-xs">
                      <thead><tr>{preview.data.columns.map(col => <th key={col.key} scope="col" className="px-2 py-1">{col.displayName}</th>)}</tr></thead>
                      <tbody>{preview.data.data.map((row, index) => (
                        <tr key={index} className="border-t border-card-border">
                          {preview.data!.columns.map(col => <td key={col.key} className="px-2 py-1">{String(row[col.key] ?? '—')}</td>)}
                        </tr>
                      ))}</tbody>
                    </table>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        <div className="px-6 py-4 border-t border-card-border bg-surface-subtle flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-text-muted bg-card-bg border border-card-border rounded-xl cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
            className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-bold text-on-accent bg-accent hover:bg-accent-hover rounded-xl shadow-sm cursor-pointer disabled:opacity-50"
          >
            {saveMutation.isPending && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />}
            {saveMutation.isPending ? 'Saving…' : editingWidget ? 'Save widget' : 'Add widget'}
          </button>
        </div>
      </div>
    </div>
  );
}
