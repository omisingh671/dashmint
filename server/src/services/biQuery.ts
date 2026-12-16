import prisma from '../lib/prisma.js';
import { escapeId } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2';
import { pagination, QueryCancelledError, readSnapshot } from '../lib/customerMysql.js';
import { dbPoolManager } from './query.js';
import { executeCustomSqlReport, prepareCustomSqlReport, readCustomSqlKpi, SqlKpiReviewRequired, WidgetSortError, type SqlOutputFilter } from './customSql.js';
import type { CsvQuery, CsvRows } from './csv.js';
import type { FilterPathBinding, SameLineFilterGroup, SqlFilterBinding, WidgetRelation } from '../lib/widgetConfig.js';
import { findRelatedFilterPaths, isFilterPathConnected, relationKey, usesCompositeFilterKey } from './filterPaths.js';
import { exactDeltaPercent } from './decimalComparison.js';
import { checkMeasureFields, getMeasureRevision, measureAggregation, measureBusinessDate, measureFilters, measureValueSql, numericMeasureType, ratioExpression, verifyMeasureGrain, MeasureReviewRequired, type MeasureDefinition, type MetricExpression } from './semanticMeasures.js';
import { completeSnapshotCalendar, planRollingSnapshot, snapshotQuantity, type SnapshotContext } from './rollingSnapshot.js';
import { bindWidgetSqlParameters, type SqlParameters } from '../lib/sqlParameters.js';
import { validateReportGrain } from './reportGrain.js';
import { CurrencyScopeError, currencyCode, exactCurrencyCondition, invalidCurrencyCheck, isCurrencyField, requireValidGroupedCurrencies, resolveMoneyScope } from './currencyScope.js';
import { traceValues, type WidgetFilterContext, type WidgetFilterTrace } from './widgetFilterContext.js';
import { buildRuleSqlCondition, parseDataSourceRuleset, resolveExistsRulesForQuery, resolveRulesetForQuery, RulesetGrainError, validateRequiredGroupBy, type ActiveFilterRule } from './dataSourceRuleset.js';

export type TimeGrain = 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year';
export type AggFunction = 'SUM' | 'COUNT' | 'COUNT_DISTINCT' | 'AVG' | 'MIN' | 'MAX' | 'NONE';
export type FilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'greaterThan'
  | 'lessThan'
  | 'between'
  | 'in'
  | 'isNull'
  | 'isNotNull';

export interface WidgetJoin {
  type: 'LEFT' | 'INNER';
  fromTable?: string;
  fromColumn: string;
  relatedTable: string;
  toColumn: string;
  preAggregate?: boolean;
}

export interface WidgetDimension {
  key: string;
  table: string;
  field: string;
  label?: string;
  timeGrain?: TimeGrain;
  fiscalStartMonth?: number;
}

export interface WidgetMetric {
  key: string;
  table: string;
  field: string;
  label?: string;
  function: AggFunction;
  format?: string;
  expression?: MetricExpression;
}

export interface WidgetFilter {
  table: string;
  field: string;
  operator: FilterOperator;
  value?: any;
  valueTo?: any;
}

export interface WidgetQueryConfig {
  measureRevisionId?: string;
  sqlFilterBindings?: SqlFilterBinding[];
  sqlParameters?: SqlParameters;
  sqlTemplateRevisionId?: string;
  baseTable: string;
  currencyCode?: string;
  customSql?: string;
  valueField?: string;
  labelField?: string;
  drillHierarchy?: Array<{ table: string; field: string; label?: string; join?: WidgetJoin }>;
  joins?: WidgetJoin[];
  dimensions?: WidgetDimension[];
  metrics?: WidgetMetric[];
  filters?: WidgetFilter[];
  sameLineFilterGroups?: SameLineFilterGroup[];
  filterPathBindings?: FilterPathBinding[];
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  limit?: number;
  dateField?: { table: string; field: string };
}

export interface PrefetchedWidgetMetadata {
  dataSourceId: string;
  currencySymbol: string;
  lastSyncedAt: string | null;
  rulesetJson?: unknown;
  knownFields: Awaited<ReturnType<typeof prisma.schemaField.findMany<{ include: { schemaModel: true } }>>>;
  relations: Awaited<ReturnType<typeof prisma.tableRelation.findMany>>;
}

export async function loadDashboardWidgetMetadata(dashboardId: string): Promise<PrefetchedWidgetMetadata> {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: {
      dataSourceId: true,
      dataSource: { select: { currencySymbol: true, lastSyncedAt: true, rulesetJson: true } }
    }
  });
  if (!dashboard?.dataSourceId) {
    throw new Error(`No data source linked to dashboard '${dashboardId}'`);
  }
  const [knownFields, relations] = await Promise.all([
    prisma.schemaField.findMany({
      where: {
        schemaModel: {
          dataSourceId: dashboard.dataSourceId,
          isVisible: true
        }
      },
      include: { schemaModel: true }
    }),
    prisma.tableRelation.findMany({
      where: { dataSourceId: dashboard.dataSourceId }
    })
  ]);
  return {
    dataSourceId: dashboard.dataSourceId,
    currencySymbol: dashboard.dataSource?.currencySymbol || '$',
    lastSyncedAt: dashboard.dataSource?.lastSyncedAt ? dashboard.dataSource.lastSyncedAt.toISOString() : null,
    rulesetJson: dashboard.dataSource?.rulesetJson ?? null,
    knownFields,
    relations
  };
}

export interface WidgetRuntimeParams {
  measureDefinition?: MeasureDefinition;
  inspectPrivateFilters?: boolean;
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  slicers?: WidgetFilter[];
  crossFilters?: WidgetFilter[];
  rowFilters?: WidgetFilter[];
  includeTotal?: boolean;
  includeComparison?: boolean;
  widgetType?: string;
  format?: string;
  signal?: AbortSignal;
  metadata?: PrefetchedWidgetMetadata;
}

export interface WidgetColumnMeta {
  key: string;
  name: string;
  displayName: string;
  type: string;
  role: 'dimension' | 'metric';
  function: AggFunction;
  format?: string;
  currencyCode?: string;
  groupedCurrency?: boolean;
  timeGrain?: TimeGrain;
}

export interface WidgetQueryResult {
  filterContext?: WidgetFilterContext;
  snapshot?: SnapshotContext;
  data: Record<string, any>[];
  columns: WidgetColumnMeta[];
  totalCount: number;
  unappliedFilters?: string[];
  comparison?: {
    previousValue: number | string | null;
    currentValue: number | string | null;
    deltaPercent: number | string | null;
  };
}

interface WidgetSqlPreview {
  sql: string;
  parameters: unknown[];
  unappliedFilters: string[];
}

export class WidgetFilterApplicabilityError extends Error {}

const describeFilterRelation = ({ fromTable, fromColumn, toTable, toColumn }: WidgetRelation) =>
  `${fromTable}.${fromColumn} → ${toTable}.${toColumn}`;

function assertSafeAlias(alias: string): string {
  if (!/^[a-zA-Z0-9_.\- ]{1,80}$/.test(alias)) {
    throw new Error(`Invalid column alias: ${alias}`);
  }
  return alias;
}

export function buildTimeGrainExpression(
  table: string,
  field: string,
  grain: TimeGrain,
  fiscalStartMonth = 1
): string {
  const col = `\`${table}\`.\`${field}\``;
  const startMonth = Number.isInteger(fiscalStartMonth) && fiscalStartMonth >= 2 && fiscalStartMonth <= 12
    ? fiscalStartMonth
    : 1;
  switch (grain) {
    case 'day':
      return `DATE_FORMAT(${col}, '%Y-%m-%d')`;
    case 'week':
      return `DATE_FORMAT(${col}, '%x-W%v')`;
    case 'month':
      return `DATE_FORMAT(${col}, '%Y-%m')`;
    case 'quarter':
      if (startMonth > 1) {
        const fyYear = `CASE WHEN MONTH(${col}) >= ${startMonth} THEN YEAR(${col}) ELSE YEAR(${col}) - 1 END`;
        const fq = `FLOOR(((MONTH(${col}) - ${startMonth} + 12) % 12) / 3) + 1`;
        return `CONCAT('FY', ${fyYear}, '-Q', ${fq})`;
      }
      return `CONCAT(YEAR(${col}), '-Q', QUARTER(${col}))`;
    case 'year':
      if (startMonth > 1) {
        return `CONCAT('FY', CASE WHEN MONTH(${col}) >= ${startMonth} THEN YEAR(${col}) ELSE YEAR(${col}) - 1 END)`;
      }
      return `CAST(YEAR(${col}) AS CHAR)`;
    default:
      return col;
  }
}

function isCalendarDateBound(val: unknown, fieldType: string): boolean {
  return (
    typeof val === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(val) &&
    ['datetime', 'timestamp'].some(t => fieldType.toLowerCase().includes(t))
  );
}

function validateCalendarDate(value: unknown) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const normalized = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(normalized.getTime()) || normalized.toISOString().slice(0, 10) !== value) {
      throw new Error(`Invalid calendar date: ${value}`);
    }
  }
}

function jsonValue(value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

const decimalTextPattern = /^-?\d+(?:\.\d+)?$/;

function widgetMetricValue(value: unknown): unknown {
  if (typeof value !== 'string' || !decimalTextPattern.test(value)) return jsonValue(value);
  const number = Number(value);
  const normalized = value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  // Retain the existing numeric result where JSON can represent the exact value.
  return Math.abs(number) <= Number.MAX_SAFE_INTEGER && String(number) === normalized ? number : value;
}

function comparisonValue(value: unknown): number | string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return typeof value === 'string' && decimalTextPattern.test(value) ? value : null;
}

function buildWhereParts(
  filters: WidgetFilter[],
  validFieldKeys: Set<string>,
  fieldTypeMap: Map<string, string>
) {
  const conditions: string[] = [];
  const params: any[] = [];
  const applied: Array<{ filter: WidgetFilter; effective: WidgetFilter }> = [];

  for (const filter of filters) {
    const key = `${filter.table}.${filter.field}`;
    if (!validFieldKeys.has(key)) {
      throw new Error(`Invalid filter column: ${key}`);
    }

    const colExpr = `\`${filter.table}\`.\`${filter.field}\``;
    const fType = fieldTypeMap.get(key) || 'varchar';
    const previousCount = conditions.length;
    let effective = filter;

    switch (filter.operator) {
      case 'equals':
        if (filter.value === null) {
          conditions.push(`${colExpr} IS NULL`);
        } else {
          conditions.push(`${colExpr} = ?`);
          params.push(filter.value);
        }
        break;
      case 'notEquals':
        if (filter.value === null) {
          conditions.push(`${colExpr} IS NOT NULL`);
        } else {
          conditions.push(`${colExpr} <> ?`);
          params.push(filter.value);
        }
        break;
      case 'contains':
        conditions.push(`${colExpr} LIKE ?`);
        params.push(`%${filter.value ?? ''}%`);
        effective = { ...filter, value: String(filter.value ?? '') };
        break;
      case 'greaterThan':
        conditions.push(`${colExpr} > ?`);
        params.push(filter.value);
        break;
      case 'lessThan':
        conditions.push(`${colExpr} < ?`);
        params.push(filter.value);
        break;
      case 'between':
        if (/date|timestamp/i.test(fType)) {
          validateCalendarDate(filter.value);
          validateCalendarDate(filter.valueTo);
        }
        if (filter.value != null && filter.value !== '') {
          conditions.push(`${colExpr} >= ?`);
          params.push(filter.value);
        }
        if (filter.valueTo != null && filter.valueTo !== '') {
          conditions.push(isCalendarDateBound(filter.valueTo, fType)
            ? `${colExpr} < DATE_ADD(?, INTERVAL 1 DAY)`
            : `${colExpr} <= ?`);
          params.push(filter.valueTo);
        }
        effective = {
          ...filter, value: filter.value === '' ? undefined : filter.value ?? undefined,
          valueTo: filter.valueTo === '' ? undefined : filter.valueTo ?? undefined
        };
        break;
      case 'in': {
        const vals = Array.isArray(filter.value) ? filter.value : [filter.value];
        const hasNull = vals.some(v => v === null);
        const cleanVals = vals.filter(v => v !== undefined && v !== null && v !== '');
        if (hasNull && cleanVals.length > 0) {
          const placeholders = cleanVals.map(() => '?').join(', ');
          conditions.push(`(${colExpr} IS NULL OR ${colExpr} IN (${placeholders}))`);
          params.push(...cleanVals);
          effective = { ...filter, value: [null, ...cleanVals] };
        } else if (hasNull) {
          conditions.push(`${colExpr} IS NULL`);
          effective = { ...filter, value: [null] };
        } else if (cleanVals.length > 0) {
          const placeholders = cleanVals.map(() => '?').join(', ');
          conditions.push(`${colExpr} IN (${placeholders})`);
          params.push(...cleanVals);
          effective = { ...filter, value: cleanVals };
        }
        break;
      }
      case 'isNull':
        conditions.push(`${colExpr} IS NULL`);
        break;
      case 'isNotNull':
        conditions.push(`${colExpr} IS NOT NULL`);
        break;
      default:
        break;
    }
    if (conditions.length > previousCount) {
      applied.push({ filter, effective });
    }
  }

  return { conditions, params, applied };
}

/**
 * Executes a Power BI-style widget query with time-grain grouping, multi-hop joins,
 * aggregations, runtime slicers, cross-filters, and optional KPI period comparisons.
 */
export function executeWidgetQuery(
  dashboardId: string,
  config: WidgetQueryConfig,
  runtime: WidgetRuntimeParams = {}
) {
  return runWidgetQuery(dashboardId, config, runtime, 'rows');
}

export function prepareWidgetCsv(
  dashboardId: string,
  config: WidgetQueryConfig,
  runtime: WidgetRuntimeParams = {}
) {
  return runWidgetQuery(dashboardId, config, runtime, 'csv');
}

export function previewWidgetSql(
  dashboardId: string,
  config: WidgetQueryConfig,
  runtime: WidgetRuntimeParams = {}
) {
  return runWidgetQuery(dashboardId, config, runtime, 'sql');
}

function runWidgetQuery(dashboardId: string, config: WidgetQueryConfig, runtime: WidgetRuntimeParams, mode: 'rows'): Promise<WidgetQueryResult>;
function runWidgetQuery(dashboardId: string, config: WidgetQueryConfig, runtime: WidgetRuntimeParams, mode: 'csv'): Promise<CsvQuery | CsvRows>;
function runWidgetQuery(dashboardId: string, config: WidgetQueryConfig, runtime: WidgetRuntimeParams, mode: 'sql'): Promise<WidgetSqlPreview>;
async function runWidgetQuery(
  dashboardId: string,
  config: WidgetQueryConfig,
  runtime: WidgetRuntimeParams,
  mode: 'rows' | 'csv' | 'sql'
): Promise<WidgetQueryResult | CsvQuery | CsvRows | WidgetSqlPreview> {
  if (runtime.signal?.aborted) {
    throw new QueryCancelledError();
  }
  const csv = mode === 'csv';
  const dashboard = runtime.metadata
    ? {
        dataSourceId: runtime.metadata.dataSourceId,
        dataSource: { currencySymbol: runtime.metadata.currencySymbol, rulesetJson: runtime.metadata.rulesetJson }
      }
    : await prisma.dashboard.findUnique({
        where: { id: dashboardId },
        select: { dataSourceId: true, dataSource: { select: { currencySymbol: true, rulesetJson: true } } }
      });

  if (!dashboard?.dataSourceId) {
    throw new Error(`No data source linked to dashboard '${dashboardId}'`);
  }
  const { dataSourceId } = dashboard;
  const dataSourceRuleset = parseDataSourceRuleset(dashboard.dataSource?.rulesetJson);
  const measure = config.measureRevisionId ? await getMeasureRevision(dataSourceId, config.measureRevisionId) : undefined;
  const definition = measure?.definition ?? runtime.measureDefinition;
  const measurePredicates: WidgetFilter[] = definition ? measureFilters(definition) : [];
  const fixedSnapshotFilter: WidgetFilter | undefined = definition?.dateField && definition.snapshotDate ? {
    table: definition.table, field: definition.dateField, operator: 'between', value: definition.snapshotDate, valueTo: definition.snapshotDate
  } : undefined;
  if (definition) {
    if (config.customSql || config.baseTable !== definition.table || (config.metrics?.length ?? 0) > 1) {
      throw new MeasureReviewRequired('Use a single reviewed measure on its structured source table.');
    }
    config = {
      ...config,
      currencyCode: definition.currencyCode,
      dateField: definition.dateField ? { table: definition.table, field: definition.dateField } : undefined,
      filters: [...measurePredicates, ...(config.filters ?? []), ...(fixedSnapshotFilter ? [fixedSnapshotFilter] : [])],
      filterPathBindings: [...(definition.filterPaths ?? []), ...(config.filterPathBindings ?? [])],
      metrics: [{ key: config.metrics?.[0]?.key ?? 'metric_val', table: definition.table, field: definition.field,
        function: measureAggregation(definition), label: measure ? `${measure.name} · v${measure.revision}` : undefined,
        ...(definition.expression ? { expression: definition.expression } : {}),
        format: definition.currencyCode && !definition.denominator ? 'currency' : 'number' }]
    };
  }
  const rowFilterEntries: WidgetFilter[] = (runtime.rowFilters ?? []).map(rf => ({ ...rf }));
  let runtimeFilters = [...(runtime.slicers || []), ...(runtime.crossFilters || []), ...rowFilterEntries];
  const systemRulesetFilters = new Set<WidgetFilter>(rowFilterEntries);
  const filterContext: WidgetFilterContext = { authoredSql: Boolean(config.customSql?.trim()), entries: [] };
  const sourceFor = (filter: WidgetFilter): WidgetFilterTrace['source'] => {
    if (systemRulesetFilters.has(filter)) return 'system';
    if (runtime.slicers?.includes(filter)) return 'page';
    if (runtime.crossFilters?.includes(filter)) return 'crossVisual';
    return filter === fixedSnapshotFilter || measurePredicates.includes(filter) ? 'measure' : 'widget';
  };
  const traceFilter = (
    filter: WidgetFilter, stage: WidgetFilterTrace['stage'], details: Partial<WidgetFilterTrace> = {}, effective = filter
  ) => {
    const source = sourceFor(filter);
    filterContext.entries.push({
      source, stage, field: `${filter.table}.${filter.field}`, operator: filter.operator,
      ...traceValues(effective.value, effective.valueTo, !runtime.inspectPrivateFilters && (source === 'widget' || source === 'measure')),
      ...details
    });
  };

  // Handle Custom Read-Only SQL Widget / KPI pinned by Super Admin
  if (config.customSql && config.customSql.trim()) {
    if (config.sameLineFilterGroups?.length) {
      throw new WidgetFilterApplicabilityError('Same-line matching requires a structured widget.');
    }
    if (config.filterPathBindings?.length) {
      throw new WidgetFilterApplicabilityError('Relationship filter paths require a structured widget.');
    }
    if (mode === 'sql') throw new Error('Open the widget’s SQL editor to see its saved statement.');
    const noSqlFilter = () => new WidgetFilterApplicabilityError('This SQL widget cannot apply the active filters. Clear those filters to see or export its SQL results.');
    const bound = bindWidgetSqlParameters(config.sqlParameters ?? [], runtimeFilters);
    if (config.filters?.length || (bound.remaining.length && !config.sqlFilterBindings?.length)) {
      throw noSqlFilter();
    }
    const sqlInputs = { parameters: config.sqlParameters, parameterValues: bound.values, sqlTemplateRevisionId: config.sqlTemplateRevisionId };
    if (!csv) {
      for (const parameter of config.sqlParameters ?? []) {
        const filter = bound.matchesByParameter.get(parameter.name);
        filterContext.entries.push({
          source: filter ? sourceFor(filter) : 'sqlDefault', stage: 'sqlInput', parameter: parameter.name,
          ...(filter && { field: `${filter.table}.${filter.field}` }),
          ...(filter && parameter.binding?.part !== 'value' && { boundary: parameter.binding?.part }),
          ...traceValues(filter ? bound.values[parameter.name] : parameter.defaultValue, undefined, !filter && !runtime.inspectPrivateFilters)
        });
      }
    }
    const code = currencyCode(config.currencyCode);
    if ((config.currencyCode || runtime.format === 'currency' || config.metrics?.some(metric => metric.format === 'currency')) && !code) {
      throw new CurrencyScopeError('Confirm the currency returned by this SQL query before displaying or exporting money totals.');
    }
    const isTableMode = (config.dimensions?.length || 0) === 0 && (config.metrics?.length || 0) === 0;
    const isChartMode = (config.dimensions?.length || 0) >= 1 && (config.metrics?.length || 0) >= 1;
    const valueLabel = (label: string) => code ? `${label} (${code})` : label;
    if (runtime.widgetType === 'kpi' || (!isTableMode && !isChartMode)) {
      if (bound.remaining.length) throw noSqlFilter();
      if (config.sqlFilterBindings?.length) throw new WidgetFilterApplicabilityError('SQL result bindings apply to table and chart widgets.');
      const valueField = config.valueField;
      if (!valueField?.trim()) {
        throw new SqlKpiReviewRequired('Choose an explicit value alias for this SQL KPI.');
      }
      const metric = config.metrics?.[0];
      const key = metric?.key || 'metric_val';
      const displayName = valueLabel(metric?.label || valueField);
      const rows = await readCustomSqlKpi(dataSourceId, config.customSql, valueField, sqlInputs);
      const data = rows.map(row => ({ [key]: widgetMetricValue(row[valueField] ?? null) }));
      if (csv) return { rows: data, columns: [{ name: key, displayName }] };
      return {
        filterContext,
        data,
        totalCount: data.length,
        columns: [{
          key,
          name: valueField,
          displayName,
          type: 'decimal',
          role: 'metric',
          function: metric?.function || 'NONE',
          format: code ? 'currency' : metric?.format || 'default',
          currencyCode: code
        }]
      };
    }

    const outputFilters: SqlOutputFilter[] = bound.remaining.map(filter => {
      const binding = config.sqlFilterBindings?.find(item => item.table === filter.table && item.field === filter.field);
      if (!binding) throw noSqlFilter();
      if (binding.kind === 'text' && (filter.operator === 'equals' || filter.operator === 'in')) {
        const values: unknown[] = filter.operator === 'in' && Array.isArray(filter.value) ? filter.value : [filter.value];
        if (values.length && values.length <= 200 && values.every((value): value is string => typeof value === 'string')) {
          if (!csv) traceFilter(filter, 'sqlOutput', { output: binding.output });
          return { kind: 'text', output: binding.output, values };
        }
      }
      if (binding.kind === 'date' && filter.operator === 'between') {
        const { value: from, valueTo: to } = filter;
        if ([from, to].every(value => value === undefined || typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) && (from || to)) {
          validateCalendarDate(from);
          validateCalendarDate(to);
          if (from && to && from > to) throw new WidgetFilterApplicabilityError('Choose an ending date on or after the start date.');
          if (!csv) traceFilter(filter, 'sqlOutput', { output: binding.output });
          return { kind: 'date', output: binding.output, from, to };
        }
      }
      throw noSqlFilter();
    });

    const sqlParams = {
      ...sqlInputs,
      page: runtime.page || 1,
      limit: Math.min(200, runtime.limit ?? config.limit ?? (isTableMode ? 20 : 50)),
      search: runtime.search,
      sortBy: runtime.sortBy,
      sortOrder: runtime.sortOrder,
      includeTotal: runtime.includeTotal,
      outputFilters,
      boundOutputs: config.sqlFilterBindings,
      stableTableSort: isTableMode
    };
    const prepared = csv ? await prepareCustomSqlReport(dashboardId, config.customSql, sqlParams) : null;
    const sqlRes = prepared
      ? { columns: prepared.columns, data: [] as Record<string, unknown>[], totalCount: 0 }
      : await executeCustomSqlReport(dashboardId, config.customSql, sqlParams);

    if (!isTableMode && config.valueField && !sqlRes.columns.some(column => column.name === config.valueField)) {
      throw new Error('The SQL query does not return the selected value column.');
    }
    if (isChartMode && config.labelField && !sqlRes.columns.some(column => column.name === config.labelField)) {
      throw new Error('The SQL query does not return the selected label column.');
    }
    if (!csv && runtime.search?.trim() && sqlRes.columns.length) {
      filterContext.entries.push({ source: 'search', stage: 'sqlOutput', value: runtime.search.trim() });
    }

    if (isTableMode) {
      if (prepared) return prepared;
      const cols: WidgetColumnMeta[] = sqlRes.columns.map(c => ({
        key: c.name,
        name: c.name,
        displayName: c.displayName,
        type: c.type,
        role: c.type === 'decimal' ? 'metric' : 'dimension',
        function: 'NONE',
        format: c.type === 'datetime' ? 'date' : 'default'
      }));
      return { data: sqlRes.data, columns: cols, totalCount: sqlRes.totalCount, filterContext };
    }

    {
      const dimCfg = config.dimensions![0];
      const metCfg = config.metrics![0];
      const lblName =
        config.labelField && sqlRes.columns.some(c => c.name === config.labelField)
          ? config.labelField
          : sqlRes.columns[0]?.name;
      const valName =
        config.valueField && sqlRes.columns.some(c => c.name === config.valueField)
          ? config.valueField
          : sqlRes.columns.find(c => c.name !== lblName && c.type === 'decimal')?.name ||
            sqlRes.columns[1]?.name ||
            sqlRes.columns[0]?.name;

      const mapRow = (r: Record<string, unknown>) => ({
        [dimCfg.key]: lblName ? r[lblName] ?? 'N/A' : 'N/A',
        [metCfg.key]: valName ? widgetMetricValue(r[valName] ?? null) : null
      });
      if (prepared) {
        return {
          ...prepared,
          columns: [
            { name: dimCfg.key, displayName: dimCfg.label || lblName || 'Category' },
            { name: metCfg.key, displayName: valueLabel(metCfg.label || valName || 'Value') }
          ],
          mapRow
        };
      }
      const rows = sqlRes.data.map(mapRow);

      return {
        filterContext,
        data: rows,
        totalCount: rows.length,
        columns: [
          {
            key: dimCfg.key,
            name: lblName || dimCfg.field,
            displayName: dimCfg.label || lblName || 'Category',
            type: 'varchar',
            role: 'dimension',
            function: 'NONE'
          },
          {
            key: metCfg.key,
            name: valName || metCfg.field,
            displayName: valueLabel(metCfg.label || valName || 'Value'),
            type: 'decimal',
            role: 'metric',
            function: metCfg.function || 'SUM',
            format: code ? 'currency' : metCfg.format || 'default',
            currencyCode: code
          }
        ]
      };
    }

  }

  const [knownFields, relations] = runtime.metadata
    ? [runtime.metadata.knownFields, runtime.metadata.relations]
    : await Promise.all([
        prisma.schemaField.findMany({
          where: {
            schemaModel: {
              dataSourceId: dashboard.dataSourceId,
              isVisible: true
            }
          },
          include: {
            schemaModel: true
          }
        }),
        prisma.tableRelation.findMany({
          where: { dataSourceId: dashboard.dataSourceId }
        })
      ]);
  const visibleFields = knownFields.filter(field => field.isVisible);
  if (definition) {
    checkMeasureFields(definition, visibleFields.filter(field => field.schemaModel.name === definition.table));
    await verifyMeasureGrain(definition, () => dbPoolManager.getPool(dataSourceId));
    filterContext.businessDate = measureBusinessDate(definition);
  }
  const currencyFields = new Map(knownFields.filter(field => isCurrencyField(field.name))
    .map(field => [field.schemaModel.name, { table: field.schemaModel.name, field: field.name, type: field.type }]));
  if (definition?.denominator && currencyFields.has(definition.table) && !definition.currencyCode) {
    throw new MeasureReviewRequired('Choose a fixed currency for ratios on a currency-scoped source table.');
  }

  const validTables = new Set(visibleFields.map(f => f.schemaModel.name));
  const validFieldKeys = new Set(visibleFields.map(f => `${f.schemaModel.name}.${f.name}`));
  const fieldTypeMap = new Map(visibleFields.map(f => [`${f.schemaModel.name}.${f.name}`, f.type]));
  const fieldMetaMap = new Map(visibleFields.map(f => [`${f.schemaModel.name}.${f.name}`, f]));

  if (!validTables.has(config.baseTable)) {
    throw new Error(`Invalid base table: ${config.baseTable}`);
  }

  const dimensions = config.dimensions || [];
  const metrics = config.metrics || [];
  if (dimensions.length === 0 && metrics.length === 0) {
    if (mode === 'sql') throw new Error('Select at least one field or measure to generate SQL.');
    return { data: [], columns: [], totalCount: 0, filterContext };
  }

  // 1. Build multi-hop FROM / JOIN clauses
  const joinedTables = new Set<string>([config.baseTable]);
  const appliedJoins: WidgetJoin[] = [];
  let asOf: string | undefined;
  let snapshotDateFilter: WidgetFilter | undefined;
  let dailyDimension: WidgetDimension | undefined;
  if (definition?.rollingSnapshot) {
    const isSnapshotDate = (field: { table: string; field: string }) => field.table === definition.table && field.field === definition.dateField;
    dailyDimension = dimensions.find(isSnapshotDate);
    if (dailyDimension && (dimensions.length !== 1 || dailyDimension.timeGrain !== 'day' || runtime.widgetType === 'kpi')) {
      throw new MeasureReviewRequired('Use only the inventory business date at day grain for a daily snapshot chart or table.');
    }
    if (config.filters?.some(isSnapshotDate)) {
      throw new MeasureReviewRequired('Use the business-date slicer to choose the inventory date or daily trend window.');
    }
    const dateFilters = runtimeFilters.filter(isSnapshotDate);
    const dateFilter = dateFilters[0];
    if (dateFilters.length > 1 || (dateFilter && (dateFilter.operator !== 'between' || typeof dateFilter.valueTo !== 'string'))) {
      throw new MeasureReviewRequired('A rolling snapshot needs a single ending date on its business-date filter.');
    }
    asOf = dateFilter?.valueTo;
    snapshotDateFilter = dateFilter;
    if (dateFilter?.value && asOf && String(dateFilter.value) > asOf) throw new MeasureReviewRequired('Choose an ending date on or after the start date.');
    runtimeFilters = runtimeFilters.filter(filter => filter !== dateFilter);
  }
  const rolling = definition && await planRollingSnapshot(
    definition, knownFields.filter(field => field.schemaModel.name === config.baseTable), () => dbPoolManager.getPool(dataSourceId), asOf,
    dailyDimension ? { from: snapshotDateFilter?.value } : undefined
  );
  if (rolling && !csv) {
    filterContext.entries.push({
      source: snapshotDateFilter ? sourceFor(snapshotDateFilter) : 'measure', stage: 'asOf',
      field: `${definition.table}.${definition.dateField}`,
      ...(rolling.context.fromDate ? { operator: 'between' as const, value: rolling.context.fromDate, valueTo: rolling.context.asOfDate } :
        { value: rolling.context.asOfDate })
    });
  }
  let sqlFrom = rolling?.from ?? `FROM \`${config.baseTable}\``;
  const joinParams: unknown[] = [];
  const preAggregatedTables = new Set((config.joins || []).filter(j => j.preAggregate).map(j => j.relatedTable));
  const preAggMetricAliases = new Map<WidgetMetric, string>();
  const preAggSubqueryFiltersConsumed = new Set<WidgetFilter>();
  const preAggSubqueryCurrencyTables = new Set<string>();

  if (preAggregatedTables.size > 0 && rolling) {
    throw new RulesetGrainError('Pre-aggregated 1:N joins cannot be combined with rolling inventory snapshots.');
  }
  for (const dim of dimensions) {
    if (preAggregatedTables.has(dim.table)) {
      throw new RulesetGrainError(`Cannot group by '${dim.table}.${dim.field}' on a pre-aggregated 1:N join. Group by the parent table instead.`);
    }
  }

  const rulesetExplicitPlan = resolveRulesetForQuery(
    dataSourceRuleset,
    config.baseTable,
    config.joins || [],
    validFieldKeys,
    [...(config.filters || []), ...runtimeFilters]
  );
  const existsExplicitPlan = resolveExistsRulesForQuery(
    dataSourceRuleset,
    config.baseTable,
    config.joins || [],
    validFieldKeys
  );
  const appendJoinOnRules = (relatedTable: string, rules: ActiveFilterRule[]) => {
    let clause = '';
    for (const rule of rules) {
      const built = buildRuleSqlCondition(rule);
      if (!built) continue;
      clause += ` AND ${built.sql}`;
      joinParams.push(...built.params);
      if (!csv) {
        filterContext.entries.push({
          source: 'system',
          stage: 'rows',
          field: `${rule.table}.${rule.field}`,
          operator: rule.operator,
          ...traceValues(rule.value, undefined, false)
        });
      }
    }
    for (const ex of existsExplicitPlan.leftJoinExists.get(relatedTable) ?? []) {
      clause += ` AND ${ex.sql}`;
      joinParams.push(...ex.params);
      if (!csv) {
        filterContext.entries.push({
          source: 'system',
          stage: 'rows',
          field: `${ex.rule.table} -> ${ex.rule.targetTable}`,
          operator: 'isNotNull',
          value: ex.rule.note || 'availability check'
        });
      }
    }
    return clause;
  };

  for (const join of config.joins || []) {
    const sourceTable = join.fromTable || config.baseTable;
    if (!joinedTables.has(sourceTable)) {
      throw new Error(`Join source table '${sourceTable}' must be baseTable or already joined`);
    }
    if (!validTables.has(join.relatedTable)) {
      throw new Error(`Invalid join table: ${join.relatedTable}`);
    }
    if (joinedTables.has(join.relatedTable)) {
      continue;
    }

    const fromKey = `${sourceTable}.${join.fromColumn}`;
    const toKey = `${join.relatedTable}.${join.toColumn}`;
    if (!validFieldKeys.has(fromKey) || !validFieldKeys.has(toKey)) {
      throw new Error(`Invalid join condition: ${fromKey} = ${toKey}`);
    }

    const joinType = join.type === 'INNER' ? 'INNER JOIN' : 'LEFT JOIN';
    if (join.preAggregate) {
      const childMetrics = metrics.filter(m => m.table === join.relatedTable);
      if (!childMetrics.length) {
        throw new RulesetGrainError(`Pre-aggregated join to '${join.relatedTable}' requires at least one metric on '${join.relatedTable}'.`);
      }
      const subSelects: string[] = [`\`${join.toColumn}\` AS \`__dm_join_key\``];
      childMetrics.forEach((m, idx) => {
        const fn = (m.function || 'NONE').toUpperCase();
        if (!['SUM', 'COUNT', 'MIN', 'MAX'].includes(fn)) {
          throw new RulesetGrainError(`Pre-aggregated 1:N join to '${join.relatedTable}' only supports SUM, COUNT, MIN, or MAX metrics.`);
        }
        if (!validFieldKeys.has(`${m.table}.${m.field}`)) {
          throw new Error(`Unauthorized or invalid metric column: ${m.table}.${m.field}`);
        }
        if (m.expression) {
          if (fn === 'COUNT' || !validFieldKeys.has(`${m.table}.${m.expression.rightField}`)) {
            throw new Error(`Invalid metric expression on ${m.table}.${m.field}`);
          }
        }
        const alias = `__dm_pa_${idx}`;
        preAggMetricAliases.set(m, alias);
        const valExpr = measureValueSql(m.table, m.field, m.expression, false);
        subSelects.push(`${fn}(${valExpr}) AS \`${alias}\``);
      });

      const subFilters = (config.filters || []).filter(f => f.table === join.relatedTable);
      for (const sf of subFilters) preAggSubqueryFiltersConsumed.add(sf);
      const { conditions: subConds, params: subParams } = buildWhereParts(subFilters, validFieldKeys, fieldTypeMap);
      const allSubConds = [...subConds];
      const allSubParams = [...subParams];

      for (const rule of dataSourceRuleset.activeFilters) {
        if (rule.table !== join.relatedTable) continue;
        if (!validFieldKeys.has(`${rule.table}.${rule.field}`)) continue;
        if (subFilters.some(sf => sf.field === rule.field)) continue;
        const built = buildRuleSqlCondition(rule);
        if (!built) continue;
        allSubConds.push(built.sql);
        allSubParams.push(...built.params);
      }

      // Apply currency scope filter inside pre-aggregated subquery when child table has a currency column
      const rowCurr = currencyFields.get(join.relatedTable);
      if (rowCurr) {
        const firstM = childMetrics[0];
        const fMeta = fieldMetaMap.get(`${firstM.table}.${firstM.field}`);
        const mFormat = [firstM.format, fMeta?.displayFormat, runtime.format].includes('currency') ? 'currency' : firstM.format || fMeta?.displayFormat;
        const scope = resolveMoneyScope({
          metric: firstM,
          aggregate: (firstM.function || 'SUM').toUpperCase(),
          format: mFormat,
          rowCurrency: rowCurr,
          declaredCode: config.currencyCode,
          sourceCode: dashboard.dataSource?.currencySymbol,
          filters: subFilters,
          groups: []
        });
        if (scope?.filter) {
          if (!validFieldKeys.has(`${scope.filter.table}.${scope.filter.field}`)) {
            throw new CurrencyScopeError('Make the currency code field visible so the query can apply a currency filter.');
          }
          const cond = exactCurrencyCondition(scope.filter);
          allSubConds.push(cond.sql);
          allSubParams.push(cond.code);
          preAggSubqueryCurrencyTables.add(join.relatedTable);
        }
      }

      const subWhere = allSubConds.length ? ` WHERE ${allSubConds.join(' AND ')}` : '';
      const subSql = `(SELECT ${subSelects.join(', ')} FROM \`${join.relatedTable}\`${subWhere} GROUP BY \`${join.toColumn}\`)`;
      sqlFrom += ` ${joinType} ${subSql} AS \`${join.relatedTable}\` ON \`${sourceTable}\`.\`${join.fromColumn}\` = \`${join.relatedTable}\`.\`__dm_join_key\``;
      joinParams.push(...allSubParams);
    } else {
      const onExtra = joinType === 'LEFT JOIN'
        ? appendJoinOnRules(join.relatedTable, rulesetExplicitPlan.leftJoinOnFilters.get(join.relatedTable) ?? [])
        : '';
      sqlFrom += ` ${joinType} \`${join.relatedTable}\` ON \`${sourceTable}\`.\`${join.fromColumn}\` = \`${join.relatedTable}\`.\`${join.toColumn}\`${onExtra}`;
    }
    appliedJoins.push({ ...join, fromTable: sourceTable });
    joinedTables.add(join.relatedTable);
  }

  // 2. Validate & construct SELECT + GROUP BY clauses
  const selectParts: string[] = [];
  const groupByParts: string[] = [];
  const timeGrainGuards: string[] = [];
  const columnsMeta: WidgetColumnMeta[] = [];
  const aliasToExpr = new Map<string, string>();
  const usedKeys = new Set<string>();

  const hasAggregation = metrics.some(m => m.function && m.function !== 'NONE');

  for (const dim of dimensions) {
    const keyRef = `${dim.table}.${dim.field}`;
    if (!validFieldKeys.has(keyRef)) {
      throw new Error(`Unauthorized or invalid dimension column: ${keyRef}`);
    }
    if (!joinedTables.has(dim.table)) {
      throw new Error(`Dimension table '${dim.table}' is not in FROM/JOIN clause`);
    }

    const safeKey = assertSafeAlias(dim.key);
    if (usedKeys.has(safeKey)) throw new Error(`Duplicate column key: ${safeKey}`);
    usedKeys.add(safeKey);

    const grain: TimeGrain = dim.timeGrain || 'none';
    const expr = dim === dailyDimension ? `${escapeId(dim.table, true)}.${escapeId(dim.field, true)}` :
      buildTimeGrainExpression(dim.table, dim.field, grain, dim.fiscalStartMonth);
    if (grain !== 'none' && dim !== dailyDimension) {
      const qualifiedDateCol = `${escapeId(dim.table, true)}.${escapeId(dim.field, true)}`;
      timeGrainGuards.push(`${qualifiedDateCol} IS NOT NULL AND YEAR(${qualifiedDateCol}) > 0`);
    }
    selectParts.push(`${expr} AS \`${safeKey}\``);
    aliasToExpr.set(safeKey, expr);

    if (hasAggregation) {
      groupByParts.push(expr);
    }

    const fMeta = fieldMetaMap.get(keyRef);
    columnsMeta.push({
      key: safeKey,
      name: keyRef,
      displayName: dim.label || (dim === dailyDimension && definition?.dateRole) || fMeta?.displayName || dim.field,
      type: fMeta?.type || 'varchar',
      role: 'dimension',
      function: 'NONE',
      format: fMeta?.displayFormat === 'currency' ? 'number' : fMeta?.displayFormat,
      timeGrain: grain
    });
  }

  const currencyFilters = new Map<string, ReturnType<typeof exactCurrencyCondition>>();
  const groupChecks: ReturnType<typeof invalidCurrencyCheck>[] = [];
  for (const metric of metrics) {
    const keyRef = `${metric.table}.${metric.field}`;
    if (!validFieldKeys.has(keyRef)) {
      throw new Error(`Unauthorized or invalid metric column: ${keyRef}`);
    }
    if (!joinedTables.has(metric.table)) {
      throw new Error(`Metric table '${metric.table}' is not in FROM/JOIN clause`);
    }

    const safeKey = assertSafeAlias(metric.key);
    if (usedKeys.has(safeKey)) throw new Error(`Duplicate column key: ${safeKey}`);
    usedKeys.add(safeKey);

    const fn = (metric.function || 'NONE').toUpperCase() as AggFunction;
    if (metric.expression) {
      if (fn === 'COUNT' || fn === 'COUNT_DISTINCT' || fn === 'NONE') {
        throw new Error('Computed arithmetic expressions require SUM, AVG, MIN, or MAX.');
      }
      const rightKey = `${metric.table}.${metric.expression.rightField}`;
      const rightMeta = fieldMetaMap.get(rightKey);
      if (!validFieldKeys.has(rightKey) || !rightMeta || !numericMeasureType.test(rightMeta.type)) {
        throw new Error(`Invalid computed expression column: ${rightKey}`);
      }
    }
    let expr = measureValueSql(metric.table, metric.field, metric.expression);

    const preAggAlias = preAggMetricAliases.get(metric);
    if (preAggAlias) {
      const outerFn = fn === 'COUNT' ? 'SUM' : fn;
      expr = `${outerFn}(\`${metric.table}\`.\`${preAggAlias}\`)`;
    } else if (fn === 'COUNT_DISTINCT') {
      expr = `COUNT(DISTINCT \`${metric.table}\`.\`${metric.field}\`)`;
    } else if (['SUM', 'COUNT', 'AVG', 'MIN', 'MAX'].includes(fn)) {
      expr = `${fn}(${expr})`;
    } else if (fn !== 'NONE') {
      throw new Error(`Invalid aggregation function: ${fn}`);
    } else if (hasAggregation) {
      groupByParts.push(expr);
    }

    const ratio = definition ? ratioExpression(definition) : undefined;
    if (ratio) expr = ratio;
    if (rolling) expr = snapshotQuantity(`${escapeId(metric.table, true)}.${escapeId(metric.field, true)}`);
    selectParts.push(`${expr} AS \`${safeKey}\``);
    aliasToExpr.set(safeKey, expr);

    const fMeta = fieldMetaMap.get(keyRef);
    const metricFormat = ratio || ['COUNT', 'COUNT_DISTINCT', 'NONE'].includes(fn) ? 'number'
      : [metric.format, fMeta?.displayFormat, runtime.format].includes('currency') ? 'currency' : metric.format || fMeta?.displayFormat;
    const rowCurrency = currencyFields.get(metric.table);
    const scope = resolveMoneyScope({
      metric,
      aggregate: fn,
      format: metricFormat,
      rowCurrency,
      declaredCode: config.currencyCode,
      sourceCode: dashboard.dataSource?.currencySymbol,
      filters: config.filters || [],
      groups: dimensions.filter(dimension => !dimension.timeGrain || dimension.timeGrain === 'none')
    });
    if (rolling && scope) throw new MeasureReviewRequired('Use a quantity rather than a currency for a rolling inventory snapshot.');
    if (scope?.filter) {
      const { table, field } = scope.filter;
      if (!validFieldKeys.has(`${table}.${field}`)) {
        throw new CurrencyScopeError('Make the currency code field visible so the query can apply a currency filter.');
      }
      if (!preAggSubqueryCurrencyTables.has(table)) {
        currencyFilters.set(`${table}.${field}`, exactCurrencyCondition(scope.filter));
      } else if (!csv) {
        filterContext.entries.push({ source: 'system', stage: 'rows', field: `${table}.${field}`, operator: 'equals', value: scope.filter.code });
      }
    }
    if (scope?.group) {
      if (runtime.widgetType && runtime.widgetType !== 'table' &&
          (runtime.widgetType !== 'bar' || dimensions.length !== 1)) {
        throw new CurrencyScopeError('Use a table or a bar chart grouped only by currency, or select one currency for this visual.');
      }
      groupChecks.push(invalidCurrencyCheck(scope.group, metric));
    }
    columnsMeta.push({
      key: safeKey,
      name: keyRef,
      displayName: `${metric.label || fMeta?.displayName || metric.field}${scope?.code ? ` (${scope.code})` : ''}`,
      type: ratio ? 'decimal' : fMeta?.type || 'decimal',
      role: 'metric',
      function: fn,
      format: scope?.code && !ratio ? 'currency' : scope?.group ? 'number' : metricFormat,
      currencyCode: ratio ? undefined : scope?.code,
      groupedCurrency: !!scope?.group
    });
  }

  // 3. Build WHERE clause (static filters + relation-propagated runtime slicers + cross-filters + search)
  const filterAnchors = new Set(joinedTables);
  const directFilters: WidgetFilter[] = (config.filters || []).filter(f => !preAggSubqueryFiltersConsumed.has(f));
  for (const filter of directFilters) {
    if (!joinedTables.has(filter.table)) {
      throw new Error(`Filter table '${filter.table}' is not in this widget's query`);
    }
  }
  const existsConditions: string[] = [];
  const existsParams: unknown[] = [];
  const unappliedFilters = new Set<string>();

  const hasVisibleRelationFields = (relation: WidgetRelation) =>
    validFieldKeys.has(`${relation.fromTable}.${relation.fromColumn}`) &&
    validFieldKeys.has(`${relation.toTable}.${relation.toColumn}`);
  const sameLineGroups = (config.sameLineFilterGroups ?? []).map(({ relation, fields }) => {
    const savedRelation = relations.find(candidate =>
      candidate.fromTable === relation.fromTable && candidate.fromColumn === relation.fromColumn &&
      candidate.toTable === relation.toTable && candidate.toColumn === relation.toColumn
    );
    if (!savedRelation || !hasVisibleRelationFields(savedRelation) ||
      !joinedTables.has(savedRelation.toTable) || joinedTables.has(savedRelation.fromTable)) {
      throw new WidgetFilterApplicabilityError('A same-line filter group needs a saved relationship from an unjoined child table to a table in this widget.');
    }
    return { relation: savedRelation, fields, activeFilters: [] as WidgetFilter[] };
  });
  const sameLineGroupByField = new Map<string, (typeof sameLineGroups)[number]>();
  for (const group of sameLineGroups) {
    for (const field of group.fields) {
      const key = `${group.relation.fromTable}.${field}`;
      if (!validFieldKeys.has(key) || sameLineGroupByField.has(key)) {
        throw new WidgetFilterApplicabilityError(`Choose visible child fields and assign each field to one same-line group. Review '${key}'.`);
      }
      sameLineGroupByField.set(key, group);
    }
  }

  const visibleRelations = relations.filter(hasVisibleRelationFields);
  const visibleRelationKeys = new Set(visibleRelations.map(relationKey));
  const filterBindings = new Map<string, FilterPathBinding>();
  const activePathRelations: WidgetRelation[] = [];
  const implicitJoins = new Map<string, WidgetRelation>();
  const implicitFilterPaths = new Map<WidgetFilter, WidgetRelation[]>();
  const inferredPaths: Array<{ filter: WidgetFilter; direction: FilterPathBinding['direction']; last: WidgetRelation }> = [];
  for (const binding of config.filterPathBindings ?? []) {
    const key = `${binding.table}.${binding.field}`;
    if (!validFieldKeys.has(key) || filterBindings.has(key) || sameLineGroupByField.has(key) ||
        !isFilterPathConnected(binding, filterAnchors, binding.table) ||
        binding.relations.some(relation => !visibleRelationKeys.has(relationKey(relation)))) {
      throw new WidgetFilterApplicabilityError(`The filter path for '${key}' is invalid or no longer available. Review the widget's query definition.`);
    }
    filterBindings.set(key, binding);
  }

  const addRelatedExists = (relation: WidgetRelation, filters: WidgetFilter[], stage: 'relatedRows' | 'sameLine') => {
    const { conditions, params, applied } = buildWhereParts(filters, validFieldKeys, fieldTypeMap);
    if (conditions.length === 0) return;
    existsConditions.push(
      `EXISTS (SELECT 1 FROM \`${relation.fromTable}\` WHERE \`${relation.fromTable}\`.\`${relation.fromColumn}\` = \`${relation.toTable}\`.\`${relation.toColumn}\` AND ${conditions.join(' AND ')})`
    );
    existsParams.push(...params);
    if (!csv) {
      for (const { filter, effective } of applied) {
        traceFilter(filter, stage, { path: [describeFilterRelation(relation)] }, effective);
      }
    }
  };

  for (const f of runtimeFilters) {
    const filterKey = `${f.table}.${f.field}`;
    if (!validFieldKeys.has(filterKey)) {
      unappliedFilters.add(filterKey);
      continue;
    }

    const sameLineGroup = sameLineGroupByField.get(filterKey);
    if (sameLineGroup) {
      sameLineGroup.activeFilters.push(f);
      continue;
    }

    if (filterAnchors.has(f.table)) {
      directFilters.push(f);
      continue;
    }

    const binding = filterBindings.get(filterKey);
    let candidates = binding ? [binding] : findRelatedFilterPaths(filterAnchors, f.table, visibleRelations);
    if (!candidates.length && joinedTables.size > filterAnchors.size) {
      // Legacy filters can also use a parent introduced by an earlier filter.
      const available = new Set([...joinedTables].filter(table => table !== f.table));
      candidates = findRelatedFilterPaths(available, f.table, visibleRelations);
    }
    if (candidates.length > 1) {
      throw new WidgetFilterApplicabilityError(`Multiple relationship paths match '${filterKey}'. Choose a filter path in the widget's query definition.`);
    }
    const [path] = candidates;
    if (!path) {
      unappliedFilters.add(filterKey);
      continue;
    }
    activePathRelations.push(...path.relations);
    if (!binding) inferredPaths.push({ filter: f, direction: path.direction, last: path.relations[path.relations.length - 1] });
    if (path.direction === 'reverse') {
      addRelatedExists(path.relations[0], [f], 'relatedRows');
      continue;
    }
    for (const rel of path.relations) {
      if (joinedTables.has(rel.toTable)) {
        const existing = implicitJoins.get(rel.toTable);
        if (!existing || relationKey(existing) !== relationKey(rel)) {
          throw new WidgetFilterApplicabilityError(`Active filters select different relationship paths to '${rel.toTable}'. Review the widget's filter paths.`);
        }
        continue;
      }
      const implicitJoinSpec = {
        type: 'LEFT' as const, fromTable: rel.fromTable, fromColumn: rel.fromColumn,
        relatedTable: rel.toTable, toColumn: rel.toColumn
      };
      const implicitOnPlan = resolveRulesetForQuery(
        dataSourceRuleset,
        config.baseTable,
        [implicitJoinSpec],
        validFieldKeys,
        [...directFilters, ...runtimeFilters]
      );
      const implicitOnExtra = appendJoinOnRules(rel.toTable, implicitOnPlan.leftJoinOnFilters.get(rel.toTable) ?? []);
      sqlFrom += ` LEFT JOIN \`${rel.toTable}\` ON \`${rel.fromTable}\`.\`${rel.fromColumn}\` = \`${rel.toTable}\`.\`${rel.toColumn}\`${implicitOnExtra}`;
      appliedJoins.push(implicitJoinSpec);
      joinedTables.add(rel.toTable);
      implicitJoins.set(rel.toTable, rel);
    }
    implicitFilterPaths.set(f, path.relations);
    directFilters.push(f);
  }
  // A later filter can introduce an independent anchor. Descendants of the
  // filtered table depend on its chosen join and cannot supply a second role.
  if (implicitJoins.size) {
    for (const { filter, direction, last } of inferredPaths) {
      const available = new Set([...joinedTables].filter(table => {
        let ancestor: string | undefined = table;
        while (ancestor) {
          if (ancestor === filter.table) return false;
          ancestor = implicitJoins.get(ancestor)?.fromTable;
        }
        return true;
      }));
      const paths = findRelatedFilterPaths(available, filter.table, visibleRelations);
      if (paths.some(path => path.direction !== direction || relationKey(path.relations[path.relations.length - 1]) !== relationKey(last))) {
        throw new WidgetFilterApplicabilityError(`Multiple relationship paths match '${filter.table}.${filter.field}'. Choose a filter path in the widget's query definition.`);
      }
    }
  }
  for (const { relation, activeFilters } of sameLineGroups) {
    addRelatedExists(relation, activeFilters, 'sameLine');
  }

  if (mode !== 'sql' && unappliedFilters.size) {
    throw new WidgetFilterApplicabilityError(`This widget cannot apply these filters: ${[...unappliedFilters].join(', ')}. Clear those filters to see or export this widget.`);
  }
  if (await usesCompositeFilterKey(() => dbPoolManager.getPool(dataSourceId), activePathRelations)) {
    throw new WidgetFilterApplicabilityError('A selected filter path uses a composite foreign key. Choose a relationship with a single-column key.');
  }
  await validateReportGrain(() => dbPoolManager.getPool(dataSourceId), config.baseTable, metrics, appliedJoins, preAggregatedTables);

  validateRequiredGroupBy(dataSourceRuleset, dimensions, metrics, [...directFilters, ...runtimeFilters]);

  const rulesetWherePlan = resolveRulesetForQuery(
    dataSourceRuleset,
    config.baseTable,
    appliedJoins,
    validFieldKeys,
    [...directFilters, ...Array.from(preAggSubqueryFiltersConsumed)]
  );
  for (const rule of rulesetWherePlan.whereFilters) {
    if (preAggregatedTables.has(rule.table)) continue;
    const wf: WidgetFilter = {
      table: rule.table,
      field: rule.field,
      operator: rule.operator,
      ...(rule.value !== undefined ? { value: rule.value } : {})
    };
    systemRulesetFilters.add(wf);
    directFilters.push(wf);
  }

  for (const ex of existsExplicitPlan.whereExists) {
    existsConditions.push(ex.sql);
    existsParams.push(...ex.params);
    if (!csv) {
      filterContext.entries.push({
        source: 'system',
        stage: rolling ? 'snapshotRows' : 'rows',
        field: `${ex.rule.table} -> ${ex.rule.targetTable}`,
        operator: 'isNotNull',
        value: ex.rule.note || 'availability check'
      });
    }
  }

  const { conditions: builtConditions, params: builtParams, applied: appliedDirectFilters } = buildWhereParts(directFilters, validFieldKeys, fieldTypeMap);
  const currencyConditions = [...currencyFilters.values()].map(filter => filter.sql);
  const currencyParams = [...currencyFilters.values()].map(filter => filter.code);
  const conditions = [...builtConditions, ...existsConditions, ...currencyConditions, ...timeGrainGuards];
  const params = [...(rolling?.values ?? []), ...joinParams, ...builtParams, ...existsParams, ...currencyParams];
  const rowsStage = rolling ? 'snapshotRows' : 'rows';
  if (!csv) {
    for (const { filter, effective } of appliedDirectFilters) {
      const path = implicitFilterPaths.get(filter);
      traceFilter(filter, rowsStage, path ? { path: path.map(describeFilterRelation) } : undefined, effective);
    }
    for (const [field, currency] of currencyFilters) {
      filterContext.entries.push({ source: 'system', stage: rowsStage, field, operator: 'equals', value: currency.code });
    }
  }

  if (runtime.search && runtime.search.trim()) {
    const searchStr = `%${runtime.search.trim()}%`;
    const searchParts: string[] = [];
    const projectedCols = [...dimensions, ...metrics];
    for (const col of projectedCols) {
      const fMeta = fieldMetaMap.get(`${col.table}.${col.field}`);
      if (fMeta && ['varchar', 'text', 'char', 'string'].some(t => fMeta.type.toLowerCase().includes(t))) {
        searchParts.push(`\`${col.table}\`.\`${col.field}\` LIKE ?`);
        params.push(searchStr);
      }
    }
    if (searchParts.length > 0) {
      conditions.push(`(${searchParts.join(' OR ')})`);
      if (!csv) filterContext.entries.push({ source: 'search', stage: rowsStage, value: runtime.search.trim() });
    }
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const groupByClause = hasAggregation && groupByParts.length > 0 ? `GROUP BY ${groupByParts.join(', ')}` : '';
  if (groupChecks.length) {
    const pool = await dbPoolManager.getPool(dataSourceId);
    const invalidRows = groupChecks.map(check => `(${check.sql})`).join(' OR ');
    const checks = [...conditions, `(${invalidRows})`];
    const [rows] = await pool.query(
      `SELECT 1 ${sqlFrom} WHERE ${checks.join(' AND ')} LIMIT 1`,
      [...params, ...groupChecks.flatMap(check => check.params)]
    );
    requireValidGroupedCurrencies(rows as unknown[]);
  }

  // 4. Build ORDER BY clause
  let orderByClause = '';
  let primarySortExpression: string | undefined;
  const tableSort = runtime.widgetType === 'table' && runtime.sortBy;
  if (tableSort) {
    const column = columnsMeta.find(col => col.key === tableSort) ||
      columnsMeta.find(col => col.name === tableSort && col.function === 'NONE');
    const primary = column && aliasToExpr.get(column.key);
    if (!primary) throw new WidgetSortError('Sort by a column displayed in the widget.');

    const direction = (runtime.sortOrder || config.sortOrder) === 'DESC' ? 'DESC' : 'ASC';
    primarySortExpression = primary;
    orderByClause = `ORDER BY ${primary} IS NULL ASC, ${primary} ${direction}`;
  } else {
    const activeSortBy = runtime.sortBy || config.sortBy;
    const activeSortOrder = (runtime.sortOrder || config.sortOrder) === 'DESC' ? 'DESC' : 'ASC';

    if (activeSortBy) {
      if (aliasToExpr.has(activeSortBy)) {
        primarySortExpression = aliasToExpr.get(activeSortBy);
        orderByClause = `ORDER BY \`${activeSortBy}\` ${activeSortOrder}`;
      } else if (validFieldKeys.has(activeSortBy)) {
        const [sTable, sField] = activeSortBy.split('.');
        if (!joinedTables.has(sTable)) {
          throw new Error(`Sort column table '${sTable}' is not in FROM/JOIN clause`);
        }
        if (hasAggregation) {
          const matchingDim = dimensions.find(d => `${d.table}.${d.field}` === activeSortBy);
          const matchingRawMetric = metrics.find(m => m.function === 'NONE' && `${m.table}.${m.field}` === activeSortBy);
          const projected = matchingDim || matchingRawMetric;
          if (!projected) {
            throw new Error(`Cannot sort aggregated query by ungrouped column '${activeSortBy}'`);
          }
          primarySortExpression = aliasToExpr.get(projected.key);
          orderByClause = `ORDER BY \`${projected.key}\` ${activeSortOrder}`;
        } else {
          primarySortExpression = `\`${sTable}\`.\`${sField}\``;
          orderByClause = `ORDER BY ${primarySortExpression} ${activeSortOrder}`;
        }
      } else {
        throw new Error(`Invalid sort column: ${activeSortBy}`);
      }
    } else {
      const timeDim = dimensions.find(d => d.timeGrain && d.timeGrain !== 'none');
      if (timeDim) {
        primarySortExpression = aliasToExpr.get(timeDim.key);
        orderByClause = `ORDER BY \`${timeDim.key}\` ASC`;
      } else if (hasAggregation && dimensions.length > 0 && metrics.length > 0) {
        primarySortExpression = aliasToExpr.get(metrics[0].key);
        orderByClause = `ORDER BY \`${metrics[0].key}\` DESC`;
      }
    }
  }

  // The limited query and the full export can otherwise choose different rows for a tie.
  if (runtime.widgetType === 'table' && orderByClause) {
    const tieBreakers = new Set(groupByParts);
    if (!hasAggregation) {
      let hasUnkeyedTable = false;
      for (const table of joinedTables) {
        const keys = knownFields.filter(field => field.schemaModel.name === table && field.isPrimaryKey);
        if (!keys.length || keys.some(key => !key.isVisible)) {
          hasUnkeyedTable = true;
          continue;
        }
        for (const name of keys.map(key => key.name).sort()) {
          tieBreakers.add(`${escapeId(table, true)}.${escapeId(name, true)}`);
        }
      }
      if (hasUnkeyedTable) {
        for (const col of columnsMeta) {
          const expr = aliasToExpr.get(col.key)!;
          tieBreakers.add(/char|text|enum|set/i.test(col.type) ? `CAST(${expr} AS BINARY)` : expr);
        }
      }
    }
    if (primarySortExpression) tieBreakers.delete(primarySortExpression);
    for (const expr of tieBreakers) orderByClause += `, ${expr} ASC`;
  }

  // 5. Pagination / Limit
  const { limit: effectiveLimit, offset } = pagination(runtime.page, runtime.limit ?? config.limit, 200);

  const groupedSql = [`SELECT ${selectParts.join(', ')}`, sqlFrom, whereClause, groupByClause].filter(Boolean).join('\n');
  let recordsSql = [groupedSql, orderByClause].filter(Boolean).join('\n');
  let readParams = params;
  if (rolling?.daily && dailyDimension) {
    const requestedSort = runtime.sortBy || config.sortBy;
    const sortCol = runtime.widgetType === 'table' && columnsMeta.find(col => col.key === requestedSort || col.name === requestedSort);
    const direction = sortCol && (runtime.sortOrder || config.sortOrder) === 'DESC' ? 'DESC' : 'ASC';
    recordsSql = completeSnapshotCalendar(groupedSql, dailyDimension.key, metrics[0].key,
      sortCol ? sortCol.key : dailyDimension.key, direction);
    readParams = [rolling.daily.calendar, ...params];
  }
  const pagedSql = `${recordsSql}\nLIMIT ? OFFSET ?`;
  const pagedParameters = [...readParams, effectiveLimit, offset];
  if (mode === 'sql') {
    return { sql: pagedSql, parameters: pagedParameters, unappliedFilters: [...unappliedFilters] };
  }
  const mapRow = (row: Record<string, unknown>) => {
    const cleaned: Record<string, any> = {};
    for (const col of columnsMeta) {
      cleaned[col.key] = !rolling && col.role === 'metric' && col.function !== 'NONE'
        ? widgetMetricValue(row[col.key])
        : jsonValue(row[col.key]);
    }
    return cleaned;
  };

  if (csv) {
    return {
      dataSourceId: dashboard.dataSourceId,
      sql: recordsSql,
      values: readParams,
      snapshot: rolling?.context,
      columns: columnsMeta.map(column => ({ name: column.key, displayName: column.displayName })),
      mapRow
    };
  }

  const pool = await dbPoolManager.getPool(dashboard.dataSourceId);
  if (runtime.signal?.aborted) {
    throw new QueryCancelledError();
  }
  const connection = await pool.getConnection();
  let aborted = false;
  let abortListener: (() => void) | undefined;
  try {
    const read = async () => {
      const isSingleAggregate = hasAggregation && groupByParts.length === 0;
      let totalCount = rolling?.daily?.days ?? (isSingleAggregate ? 1 : 0);
      if (runtime.includeTotal && !isSingleAggregate && !rolling?.daily) {
        const countSql = hasAggregation
          ? `SELECT COUNT(*) AS total FROM (SELECT 1 ${sqlFrom} ${whereClause} ${groupByClause}) AS sub`
          : `SELECT COUNT(*) AS total ${sqlFrom} ${whereClause}`;

        const [countRes] = await connection.query<Array<RowDataPacket & { total: number }>>(countSql, params);
        totalCount = Number(countRes[0]?.total ?? 0);
      }

      const [rawRows] = await connection.query(pagedSql, pagedParameters);
      const currentRows = rawRows as Record<string, unknown>[];
      const data = currentRows.map(mapRow);

      if (!runtime.includeTotal) {
        totalCount = data.length;
      }

      // 6. Optional previous-period comparison for KPI cards
      let comparison: WidgetQueryResult['comparison'];
      if (!definition?.snapshotDate && !rolling && runtime.includeComparison && dimensions.length === 0 && metrics.length === 1) {
        const dateTarget = config.dateField;
        const eligibleRanges = (runtime.slicers || []).filter(
          s =>
            s.operator === 'between' &&
            s.value &&
            s.valueTo &&
            (!dateTarget || (s.table === dateTarget.table && s.field === dateTarget.field))
        );
        const activeDateRange = eligibleRanges.length === 1 ? eligibleRanges[0] : undefined;

        if (activeDateRange && directFilters.includes(activeDateRange) &&
          /^\d{4}-\d{2}-\d{2}$/.test(String(activeDateRange.value)) &&
          /^\d{4}-\d{2}-\d{2}$/.test(String(activeDateRange.valueTo))) {
          const startMs = Date.parse(String(activeDateRange.value));
          const endMs = Date.parse(String(activeDateRange.valueTo));
          if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
            const spanMs = endMs - startMs + 86400000;
            const prevEnd = new Date(startMs - 86400000).toISOString().slice(0, 10);
            const prevStart = new Date(startMs - spanMs).toISOString().slice(0, 10);

            const prevFilters = directFilters.map(f =>
              f === activeDateRange ? { ...f, value: prevStart, valueTo: prevEnd } : f
            );
            const prevWhere = buildWhereParts(prevFilters, validFieldKeys, fieldTypeMap);
            const prevConds = [...prevWhere.conditions, ...existsConditions, ...currencyConditions];
            const prevAllParams = [...joinParams, ...prevWhere.params, ...existsParams, ...currencyParams];
            const prevWhereSql = prevConds.length > 0 ? `WHERE ${prevConds.join(' AND ')}` : '';
            const prevSql = `SELECT ${selectParts[0]} ${sqlFrom} ${prevWhereSql}`;
            const [prevRows] = await connection.query(prevSql, prevAllParams);
            filterContext.entries.push({
              source: 'system', stage: 'previousPeriod', field: `${activeDateRange.table}.${activeDateRange.field}`,
              operator: 'between', value: prevStart, valueTo: prevEnd
            });
            const key = metrics[0].key;
            const previous = (prevRows as Record<string, unknown>[])[0]?.[key];
            const previousValue = comparisonValue(widgetMetricValue(previous));
            const currentValue = comparisonValue(data[0]?.[key]);
            comparison = {
              previousValue,
              currentValue,
              deltaPercent: previousValue === null || currentValue === null
                ? null : exactDeltaPercent(currentRows[0]?.[key], previous)
            };
          }
        }
      }

      return {
        data, columns: columnsMeta, totalCount, comparison, filterContext,
        ...(unappliedFilters.size ? { unappliedFilters: [...unappliedFilters] } : {}),
        snapshot: rolling?.context
      };
    };
    const needsComparison = !definition?.snapshotDate && !rolling && runtime.includeComparison && dimensions.length === 0 && metrics.length === 1 &&
      runtime.slicers?.some(filter => filter.operator === 'between' && filter.value && filter.valueTo);
    const execPromise = needsComparison || (runtime.includeTotal && (!hasAggregation || groupByParts.length > 0))
      ? readSnapshot(connection, read)
      : read();
    if (!runtime.signal) {
      return await execPromise;
    }
    return await new Promise<WidgetQueryResult>((resolve, reject) => {
      abortListener = () => {
        aborted = true;
        try {
          connection.destroy();
        } catch {
          // ignore destroy errors
        }
        reject(new QueryCancelledError());
      };
      if (runtime.signal!.aborted) {
        abortListener();
        return;
      }
      runtime.signal!.addEventListener('abort', abortListener, { once: true });
      execPromise.then(resolve, reject);
    });
  } finally {
    if (abortListener && runtime.signal) {
      runtime.signal.removeEventListener('abort', abortListener);
    }
    if (aborted) {
      try {
        connection.destroy();
      } catch {
        // already destroyed
      }
    } else {
      connection.release();
    }
  }
}

const tableRowCountCache = new Map<string, { expiresAt: number; counts: Map<string, number> }>();

/**
 * Fetches estimated table row counts from INFORMATION_SCHEMA.TABLES in a single fast metadata query.
 */
export async function getEstimatedTableRowCounts(dashboardId: string): Promise<Map<string, number>> {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { dataSourceId: true }
  });
  if (!dashboard?.dataSourceId) return new Map();

  const cached = tableRowCountCache.get(dashboard.dataSourceId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.counts;
  }

  const counts = new Map<string, number>();
  try {
    const pool = await dbPoolManager.getPool(dashboard.dataSourceId);
    const [rows] = await pool.query<Array<RowDataPacket & { tableName: string; rowCount: number | string | null }>>(
      `SELECT TABLE_NAME AS tableName, COALESCE(TABLE_ROWS, 0) AS rowCount
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA = DATABASE()`
    );
    for (const row of rows) {
      if (row.tableName) {
        counts.set(String(row.tableName), Number(row.rowCount ?? 0));
      }
    }
    tableRowCountCache.set(dashboard.dataSourceId, {
      expiresAt: Date.now() + 5 * 60_000,
      counts
    });
  } catch {
    // Metadata lookup is best-effort for query planning
  }
  return counts;
}

export function parseMysqlEnumValues(columnType: string): string[] {
  const match = columnType.trim().match(/^enum\((.+)\)$/i);
  if (!match) return [];
  const inner = match[1];
  const values: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "'") {
      if (inQuotes && inner[i + 1] === "'") {
        current += "'";
        i++;
      } else {
        inQuotes = !inQuotes;
        if (!inQuotes) {
          values.push(current);
          current = '';
        }
      }
    } else if (inQuotes) {
      current += ch;
    }
  }
  return values.filter(v => v !== '');
}

/**
 * Fetches distinct values for a slicer dropdown safely from the linked DataSource.
 * Supports optional bounded sampling, timeout hints, and zero-scan ENUM metadata lookup for AI hints.
 */
export async function getSlicerDistinctValues(
  dashboardId: string,
  table: string,
  field: string,
  search = '',
  limit = 100,
  options?: {
    maxExecutionMs?: number;
    sampleRows?: number;
    preferEnumMetadata?: boolean;
  }
): Promise<string[]> {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { dataSourceId: true }
  });

  if (!dashboard?.dataSourceId) {
    throw new Error(`No data source linked to dashboard '${dashboardId}'`);
  }

  const schemaField = await prisma.schemaField.findFirst({
    where: {
      name: field,
      isVisible: true,
      schemaModel: {
        dataSourceId: dashboard.dataSourceId,
        name: table,
        isVisible: true
      }
    }
  });

  if (!schemaField) {
    throw new Error(`Invalid slicer field: ${table}.${field}`);
  }

  const pool = await dbPoolManager.getPool(dashboard.dataSourceId);
  const safeLimit = Math.min(200, Math.max(1, limit));

  if ((options?.preferEnumMetadata || options?.maxExecutionMs) && schemaField.type.toLowerCase() === 'enum' && !search.trim()) {
    try {
      const [colRows] = await pool.query<Array<RowDataPacket & { columnType: string }>>(
        `SELECT COLUMN_TYPE AS columnType
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
         LIMIT 1`,
        [table, field]
      );
      const enumVals = parseMysqlEnumValues(String(colRows[0]?.columnType ?? ''));
      if (enumVals.length > 0) {
        return enumVals.slice(0, safeLimit);
      }
    } catch {
      // Fall back to bounded table query if metadata query fails
    }
  }

  const params: any[] = [];
  let searchSql = '';
  if (search.trim()) {
    searchSql = `AND \`${field}\` LIKE ?`;
    params.push(`%${search.trim()}%`);
  }

  const maxExecHint = options?.maxExecutionMs
    ? `/*+ MAX_EXECUTION_TIME(${Math.max(200, Math.min(30_000, Math.floor(options.maxExecutionMs)))}) */ `
    : '';

  let sql: string;
  if (options?.sampleRows && options.sampleRows > 0) {
    const safeSample = Math.min(100_000, Math.max(100, Math.floor(options.sampleRows)));
    params.push(safeSample, safeLimit);
    sql = `SELECT ${maxExecHint}DISTINCT \`val\`
     FROM (
       SELECT \`${field}\` AS \`val\`
       FROM \`${table}\`
       WHERE \`${field}\` IS NOT NULL ${searchSql}
       LIMIT ?
     ) AS \`_dm_sample\`
     ORDER BY \`val\` ASC
     LIMIT ?`;
  } else {
    params.push(safeLimit);
    sql = `SELECT ${maxExecHint}DISTINCT \`${field}\` AS val
     FROM \`${table}\`
     WHERE \`${field}\` IS NOT NULL ${searchSql}
     ORDER BY \`${field}\` ASC
     LIMIT ?`;
  }

  const [rows] = await pool.query(sql, params);

  return (rows as any[])
    .map(r => r.val)
    .filter(v => v !== null && v !== undefined && String(v) !== '')
    .map(v => String(v));
}
