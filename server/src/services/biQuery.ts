import prisma from '../lib/prisma.js';
import { dbPoolManager } from './query.js';
import { executeCustomSqlReport, prepareCustomSqlReport } from './customSql.js';
import type { CsvQuery } from './csv.js';
import type { SameLineFilterGroup } from '../lib/widgetConfig.js';
import { validateReportGrain } from './reportGrain.js';
import { CurrencyScopeError, currencyCode, exactCurrencyCondition, invalidCurrencyCheck, isCurrencyField, requireValidGroupedCurrencies, resolveMoneyScope } from './currencyScope.js';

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
}

export interface WidgetDimension {
  key: string;
  table: string;
  field: string;
  label?: string;
  timeGrain?: TimeGrain;
}

export interface WidgetMetric {
  key: string;
  table: string;
  field: string;
  label?: string;
  function: AggFunction;
  format?: string;
}

export interface WidgetFilter {
  table: string;
  field: string;
  operator: FilterOperator;
  value?: any;
  valueTo?: any;
}

export interface WidgetQueryConfig {
  baseTable: string;
  currencyCode?: string;
  customSql?: string;
  valueField?: string;
  labelField?: string;
  joins?: WidgetJoin[];
  dimensions?: WidgetDimension[];
  metrics?: WidgetMetric[];
  filters?: WidgetFilter[];
  sameLineFilterGroups?: SameLineFilterGroup[];
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  limit?: number;
  dateField?: { table: string; field: string };
}

export interface WidgetRuntimeParams {
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  slicers?: WidgetFilter[];
  crossFilters?: WidgetFilter[];
  includeTotal?: boolean;
  includeComparison?: boolean;
  widgetType?: string;
  format?: string;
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
  data: Record<string, any>[];
  columns: WidgetColumnMeta[];
  totalCount: number;
  unappliedFilters?: string[];
  comparison?: {
    previousValue: number | null;
    currentValue: number | null;
    deltaPercent: number | null;
  };
}

interface WidgetSqlPreview {
  sql: string;
  parameters: unknown[];
  unappliedFilters: string[];
}

export class WidgetFilterApplicabilityError extends Error {}

function assertSafeAlias(alias: string): string {
  if (!/^[a-zA-Z0-9_.\- ]{1,80}$/.test(alias)) {
    throw new Error(`Invalid column alias: ${alias}`);
  }
  return alias;
}

function buildTimeGrainExpression(table: string, field: string, grain: TimeGrain): string {
  const col = `\`${table}\`.\`${field}\``;
  switch (grain) {
    case 'day':
      return `DATE_FORMAT(${col}, '%Y-%m-%d')`;
    case 'week':
      return `DATE_FORMAT(${col}, '%x-W%v')`;
    case 'month':
      return `DATE_FORMAT(${col}, '%Y-%m')`;
    case 'quarter':
      return `CONCAT(YEAR(${col}), '-Q', QUARTER(${col}))`;
    case 'year':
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

function widgetMetricValue(value: unknown): unknown {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value)) return jsonValue(value);
  const number = Number(value);
  const normalized = value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  // Retain the existing numeric result where JSON can represent the exact value.
  return Math.abs(number) <= Number.MAX_SAFE_INTEGER && String(number) === normalized ? number : value;
}

function buildWhereParts(
  filters: WidgetFilter[],
  validFieldKeys: Set<string>,
  fieldTypeMap: Map<string, string>
): { conditions: string[]; params: any[] } {
  const conditions: string[] = [];
  const params: any[] = [];

  for (const filter of filters) {
    const key = `${filter.table}.${filter.field}`;
    if (!validFieldKeys.has(key)) {
      throw new Error(`Invalid filter column: ${key}`);
    }

    const colExpr = `\`${filter.table}\`.\`${filter.field}\``;
    const fType = fieldTypeMap.get(key) || 'varchar';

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
        break;
      case 'in': {
        const vals = Array.isArray(filter.value) ? filter.value : [filter.value];
        const cleanVals = vals.filter(v => v !== undefined && v !== '');
        if (cleanVals.length > 0) {
          const placeholders = cleanVals.map(() => '?').join(', ');
          conditions.push(`${colExpr} IN (${placeholders})`);
          params.push(...cleanVals);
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
  }

  return { conditions, params };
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
function runWidgetQuery(dashboardId: string, config: WidgetQueryConfig, runtime: WidgetRuntimeParams, mode: 'csv'): Promise<CsvQuery>;
function runWidgetQuery(dashboardId: string, config: WidgetQueryConfig, runtime: WidgetRuntimeParams, mode: 'sql'): Promise<WidgetSqlPreview>;
async function runWidgetQuery(
  dashboardId: string,
  config: WidgetQueryConfig,
  runtime: WidgetRuntimeParams,
  mode: 'rows' | 'csv' | 'sql'
): Promise<WidgetQueryResult | CsvQuery | WidgetSqlPreview> {
  const csv = mode === 'csv';
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { dataSourceId: true, dataSource: { select: { currencySymbol: true } } }
  });

  if (!dashboard?.dataSourceId) {
    throw new Error(`No data source linked to dashboard '${dashboardId}'`);
  }
  const { dataSourceId } = dashboard;
  const runtimeFilters = [...(runtime.slicers || []), ...(runtime.crossFilters || [])];

  // Handle Custom Read-Only SQL Widget / KPI pinned by Super Admin
  if (config.customSql && config.customSql.trim()) {
    if (config.sameLineFilterGroups?.length) {
      throw new WidgetFilterApplicabilityError('Same-line matching requires a structured widget.');
    }
    if (mode === 'sql') throw new Error('Open the widget’s SQL editor to see its saved statement.');
    if (runtimeFilters.length || config.filters?.length) {
      throw new WidgetFilterApplicabilityError('This SQL widget cannot apply the active filters. Clear those filters to see or export its SQL results.');
    }
    const code = currencyCode(config.currencyCode);
    if ((config.currencyCode || runtime.format === 'currency' || config.metrics?.some(metric => metric.format === 'currency')) && !code) {
      throw new CurrencyScopeError('Confirm the currency returned by this SQL query before displaying or exporting money totals.');
    }
    const isTableMode = (config.dimensions?.length || 0) === 0 && (config.metrics?.length || 0) === 0;
    const isChartMode = (config.dimensions?.length || 0) >= 1 && (config.metrics?.length || 0) >= 1;
    const valueLabel = (label: string) => code ? `${label} (${code})` : label;
    const sqlParams = {
      page: runtime.page || 1,
      limit: Math.min(200, runtime.limit ?? config.limit ?? (isTableMode ? 20 : 50)),
      search: runtime.search,
      sortBy: runtime.sortBy,
      sortOrder: runtime.sortOrder,
      includeTotal: runtime.includeTotal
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
      return { data: sqlRes.data, columns: cols, totalCount: sqlRes.totalCount };
    }

    if (isChartMode) {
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

    // Single-Value KPI Mode
    const metCfg = config.metrics?.[0] || {
      key: 'metric_val',
      table: 'custom_sql',
      field: 'value',
      label: 'Value',
      function: 'NONE' as AggFunction
    };
    const valCol =
      config.valueField && sqlRes.columns.some(c => c.name === config.valueField)
        ? config.valueField
        : sqlRes.columns.find(c => c.type === 'decimal')?.name || sqlRes.columns[0]?.name;
    const mapRow = (row: Record<string, unknown>) => ({
      [metCfg.key]: valCol ? widgetMetricValue(row[valCol] ?? null) : null
    });
    if (prepared) {
      return {
        ...prepared,
        sql: `${prepared.sql} LIMIT 1`,
        columns: [{ name: metCfg.key, displayName: valueLabel(metCfg.label || valCol || 'KPI Value') }],
        mapRow
      };
    }

    return {
      data: [mapRow(sqlRes.data[0] ?? {})],
      totalCount: 1,
      columns: [
        {
          key: metCfg.key,
          name: valCol || metCfg.field,
          displayName: valueLabel(metCfg.label || valCol || 'KPI Value'),
          type: 'decimal',
          role: 'metric',
          function: metCfg.function || 'NONE',
          format: code ? 'currency' : metCfg.format || 'default',
          currencyCode: code
        }
      ]
    };
  }

  const [knownFields, relations] = await Promise.all([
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
  const currencyFields = new Map(knownFields.filter(field => isCurrencyField(field.name))
    .map(field => [field.schemaModel.name, { table: field.schemaModel.name, field: field.name, type: field.type }]));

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
    return { data: [], columns: [], totalCount: 0 };
  }

  // 1. Build multi-hop FROM / JOIN clauses
  const joinedTables = new Set<string>([config.baseTable]);
  const appliedJoins: WidgetJoin[] = [];
  let sqlFrom = `FROM \`${config.baseTable}\``;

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
    sqlFrom += ` ${joinType} \`${join.relatedTable}\` ON \`${sourceTable}\`.\`${join.fromColumn}\` = \`${join.relatedTable}\`.\`${join.toColumn}\``;
    appliedJoins.push({ ...join, fromTable: sourceTable });
    joinedTables.add(join.relatedTable);
  }

  // 2. Validate & construct SELECT + GROUP BY clauses
  const selectParts: string[] = [];
  const groupByParts: string[] = [];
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
    const expr = buildTimeGrainExpression(dim.table, dim.field, grain);
    selectParts.push(`${expr} AS \`${safeKey}\``);
    aliasToExpr.set(safeKey, expr);

    if (hasAggregation) {
      groupByParts.push(expr);
    }

    const fMeta = fieldMetaMap.get(keyRef);
    columnsMeta.push({
      key: safeKey,
      name: keyRef,
      displayName: dim.label || fMeta?.displayName || dim.field,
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
    let expr = `\`${metric.table}\`.\`${metric.field}\``;

    if (fn === 'COUNT_DISTINCT') {
      expr = `COUNT(DISTINCT \`${metric.table}\`.\`${metric.field}\`)`;
    } else if (['SUM', 'COUNT', 'AVG', 'MIN', 'MAX'].includes(fn)) {
      expr = `${fn}(\`${metric.table}\`.\`${metric.field}\`)`;
    } else if (fn !== 'NONE') {
      throw new Error(`Invalid aggregation function: ${fn}`);
    } else if (hasAggregation) {
      groupByParts.push(expr);
    }

    selectParts.push(`${expr} AS \`${safeKey}\``);
    aliasToExpr.set(safeKey, expr);

    const fMeta = fieldMetaMap.get(keyRef);
    const metricFormat = ['COUNT', 'COUNT_DISTINCT', 'NONE'].includes(fn) ? 'number'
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
    if (scope?.filter) {
      const { table, field } = scope.filter;
      if (!validFieldKeys.has(`${table}.${field}`)) {
        throw new CurrencyScopeError('Make the currency code field visible so the query can apply a currency filter.');
      }
      currencyFilters.set(`${table}.${field}`, exactCurrencyCondition(scope.filter));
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
      type: fMeta?.type || 'decimal',
      role: 'metric',
      function: fn,
      format: scope?.code ? 'currency' : scope?.group ? 'number' : metricFormat,
      currencyCode: scope?.code,
      groupedCurrency: !!scope?.group
    });
  }

  // 3. Build WHERE clause (static filters + relation-propagated runtime slicers + cross-filters + search)
  const findOutgoingJoinPath = (targetTable: string) => {
    if (joinedTables.has(targetTable)) return [];
    const queue: Array<{ table: string; path: typeof relations }> = [];
    const visited = new Set<string>(joinedTables);
    for (const startTable of joinedTables) {
      queue.push({ table: startTable, path: [] });
    }

    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr.path.length >= 3) continue;
      for (const rel of relations) {
        if (rel.fromTable !== curr.table) continue;
        if (!validTables.has(rel.toTable)) continue;
        if (!validFieldKeys.has(`${rel.fromTable}.${rel.fromColumn}`) || !validFieldKeys.has(`${rel.toTable}.${rel.toColumn}`)) {
          continue;
        }
        const nextPath = [...curr.path, rel];
        if (rel.toTable === targetTable) return nextPath;
        if (!visited.has(rel.toTable)) {
          visited.add(rel.toTable);
          queue.push({ table: rel.toTable, path: nextPath });
        }
      }
    }
    return null;
  };

  const directFilters: WidgetFilter[] = [...(config.filters || [])];
  for (const filter of directFilters) {
    if (!joinedTables.has(filter.table)) {
      throw new Error(`Filter table '${filter.table}' is not in this widget's query`);
    }
  }
  const existsConditions: string[] = [];
  const existsParams: unknown[] = [];
  const unappliedFilters = new Set<string>();

  const hasVisibleRelationFields = (relation: SameLineFilterGroup['relation']) =>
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

  const addRelatedExists = (relation: SameLineFilterGroup['relation'], filters: WidgetFilter[]) => {
    const { conditions, params } = buildWhereParts(filters, validFieldKeys, fieldTypeMap);
    if (conditions.length === 0) return;
    existsConditions.push(
      `EXISTS (SELECT 1 FROM \`${relation.fromTable}\` WHERE \`${relation.fromTable}\`.\`${relation.fromColumn}\` = \`${relation.toTable}\`.\`${relation.toColumn}\` AND ${conditions.join(' AND ')})`
    );
    existsParams.push(...params);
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

    if (joinedTables.has(f.table)) {
      directFilters.push(f);
      continue;
    }

    // Try N:1 outgoing join path (preserves cardinality of baseTable)
    const joinPath = findOutgoingJoinPath(f.table);
    if (joinPath && joinPath.length > 0) {
      for (const rel of joinPath) {
        if (!joinedTables.has(rel.toTable)) {
          sqlFrom += ` LEFT JOIN \`${rel.toTable}\` ON \`${rel.fromTable}\`.\`${rel.fromColumn}\` = \`${rel.toTable}\`.\`${rel.toColumn}\``;
          appliedJoins.push({
            type: 'LEFT', fromTable: rel.fromTable, fromColumn: rel.fromColumn,
            relatedTable: rel.toTable, toColumn: rel.toColumn
          });
          joinedTables.add(rel.toTable);
        }
      }
      directFilters.push(f);
      continue;
    }

    // Fallback: 1-hop reverse FK filter using EXISTS (prevents SUM/COUNT row duplication)
    const reverseRel = relations.find(
      r =>
        r.fromTable === f.table &&
        joinedTables.has(r.toTable) &&
        hasVisibleRelationFields(r)
    );
    if (reverseRel) {
      addRelatedExists(reverseRel, [f]);
    } else {
      unappliedFilters.add(filterKey);
    }
  }
  for (const { relation, activeFilters } of sameLineGroups) {
    addRelatedExists(relation, activeFilters);
  }

  if (csv && unappliedFilters.size) {
    throw new WidgetFilterApplicabilityError(`This widget cannot apply these filters: ${[...unappliedFilters].join(', ')}. Clear them and retry the export.`);
  }
  await validateReportGrain(() => dbPoolManager.getPool(dataSourceId), config.baseTable, metrics, appliedJoins);

  const { conditions: builtConditions, params: builtParams } = buildWhereParts(directFilters, validFieldKeys, fieldTypeMap);
  const currencyConditions = [...currencyFilters.values()].map(filter => filter.sql);
  const currencyParams = [...currencyFilters.values()].map(filter => filter.code);
  const conditions = [...builtConditions, ...existsConditions, ...currencyConditions];
  const params = [...builtParams, ...existsParams, ...currencyParams];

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
  const activeSortBy = runtime.sortBy || config.sortBy;
  const activeSortOrder = (runtime.sortOrder || config.sortOrder) === 'DESC' ? 'DESC' : 'ASC';

  if (activeSortBy) {
    if (aliasToExpr.has(activeSortBy)) {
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
        orderByClause = `ORDER BY \`${projected.key}\` ${activeSortOrder}`;
      } else {
        orderByClause = `ORDER BY \`${sTable}\`.\`${sField}\` ${activeSortOrder}`;
      }
    } else {
      throw new Error(`Invalid sort column: ${activeSortBy}`);
    }
  } else {
    const timeDim = dimensions.find(d => d.timeGrain && d.timeGrain !== 'none');
    if (timeDim) {
      orderByClause = `ORDER BY \`${timeDim.key}\` ASC`;
    } else if (hasAggregation && dimensions.length > 0 && metrics.length > 0) {
      orderByClause = `ORDER BY \`${metrics[0].key}\` DESC`;
    }
  }

  // 5. Pagination / Limit
  const effectiveLimit = Math.min(50000, Math.max(1, Number(runtime.limit ?? config.limit ?? 200)));
  const page = Math.max(1, Number(runtime.page || 1));
  const offset = (page - 1) * effectiveLimit;

  const recordsSql = [
    `SELECT ${selectParts.join(', ')}`, sqlFrom, whereClause, groupByClause, orderByClause
  ].filter(Boolean).join('\n');
  const pagedSql = `${recordsSql}\nLIMIT ? OFFSET ?`;
  const pagedParameters = [...params, effectiveLimit, offset];
  if (mode === 'sql') {
    return { sql: pagedSql, parameters: pagedParameters, unappliedFilters: [...unappliedFilters] };
  }
  const mapRow = (row: Record<string, unknown>) => {
    const cleaned: Record<string, any> = {};
    for (const col of columnsMeta) {
      cleaned[col.key] = col.role === 'metric' && col.function !== 'NONE'
        ? widgetMetricValue(row[col.key])
        : jsonValue(row[col.key]);
    }
    return cleaned;
  };

  if (csv) {
    return {
      dataSourceId: dashboard.dataSourceId,
      sql: recordsSql,
      values: params,
      columns: columnsMeta.map(column => ({ name: column.key, displayName: column.displayName })),
      mapRow
    };
  }

  const pool = await dbPoolManager.getPool(dashboard.dataSourceId);
  const isSingleAggregate = hasAggregation && groupByParts.length === 0;
  let totalCount = isSingleAggregate ? 1 : 0;
  if (runtime.includeTotal && !isSingleAggregate) {
    const countSql = hasAggregation
      ? `SELECT COUNT(*) AS total FROM (SELECT 1 ${sqlFrom} ${whereClause} ${groupByClause}) AS sub`
      : `SELECT COUNT(*) AS total ${sqlFrom} ${whereClause}`;
    const [countRes] = await pool.query(countSql, params);
    totalCount = Number((countRes as any)[0]?.total || 0);
  }

  const [rawRows] = await pool.query(pagedSql, pagedParameters);
  const data = (rawRows as Record<string, unknown>[]).map(mapRow);

  if (!runtime.includeTotal) {
    totalCount = data.length;
  }

  // 6. Optional previous-period comparison for KPI cards
  let comparison: WidgetQueryResult['comparison'];
  if (runtime.includeComparison && dimensions.length === 0 && metrics.length === 1) {
    const dateTarget = config.dateField;
    const activeDateRange = (runtime.slicers || []).find(
      s =>
        s.operator === 'between' &&
        s.value &&
        s.valueTo &&
        (!dateTarget || (s.table === dateTarget.table && s.field === dateTarget.field))
    );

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
        const prevAllParams = [...prevWhere.params, ...existsParams, ...currencyParams];
        const prevWhereSql = prevConds.length > 0 ? `WHERE ${prevConds.join(' AND ')}` : '';
        const prevSql = `SELECT ${selectParts[0]} ${sqlFrom} ${prevWhereSql}`;
        const [prevRows] = await pool.query(prevSql, prevAllParams);
        const rawPrev = (prevRows as any[])[0]?.[metrics[0].key];
        const previous = widgetMetricValue(rawPrev);
        const current = data[0]?.[metrics[0].key];
        const prevVal = typeof previous === 'number' ? previous : null;
        const currVal = typeof current === 'number' ? current : null;

        let deltaPercent: number | null = null;
        if (currVal !== null && prevVal !== null && prevVal !== 0) {
          deltaPercent = Number((((currVal - prevVal) / Math.abs(prevVal)) * 100).toFixed(1));
        }

        comparison = {
          previousValue: prevVal,
          currentValue: currVal,
          deltaPercent
        };
      }
    }
  }

  return {
    data, columns: columnsMeta, totalCount, comparison,
    ...(unappliedFilters.size ? { unappliedFilters: [...unappliedFilters] } : {})
  };
}

/**
 * Fetches distinct values for a slicer dropdown safely from the linked DataSource.
 */
export async function getSlicerDistinctValues(
  dashboardId: string,
  table: string,
  field: string,
  search = '',
  limit = 100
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

  const params: any[] = [];
  let searchSql = '';
  if (search.trim()) {
    searchSql = `AND \`${field}\` LIKE ?`;
    params.push(`%${search.trim()}%`);
  }
  params.push(safeLimit);

  const [rows] = await pool.query(
    `SELECT DISTINCT \`${field}\` AS val
     FROM \`${table}\`
     WHERE \`${field}\` IS NOT NULL ${searchSql}
     ORDER BY \`${field}\` ASC
     LIMIT ?`,
    params
  );

  return (rows as any[])
    .map(r => r.val)
    .filter(v => v !== null && v !== undefined && String(v) !== '')
    .map(v => String(v));
}
