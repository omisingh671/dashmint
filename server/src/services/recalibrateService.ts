import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { createAuditLog } from './audit.js';
import { snapshotDashboardPages } from './autoDashboard.js';
import { prepareWidgetCsv, type WidgetQueryConfig } from './biQuery.js';
import { isCurrencyField, resolveIsoCurrency } from './currencyScope.js';
import { prepareReportRecords } from './query.js';
import { authorizedQueryCache } from './queryCache.js';
import { resetQualityProfilerCache } from './schemaProfiler.js';
import { discoverSemanticCatalog } from './semanticUnderstander.js';
import {
  generateDraftFromRecommendations,
  generateRecommendations
} from './recommendationEngine.js';
import {
  dataSourceRulesetSchema,
  parseDataSourceRuleset,
  parseRulesetFromText,
  suggestRulesetFromSchema,
  type DataSourceRuleset
} from './dataSourceRuleset.js';

export const saveRulesetRequestSchema = z.object({
  domainContext: z.string().max(40_000).nullable().optional(),
  ruleset: dataSourceRulesetSchema,
  applyHiddenColumns: z.boolean().optional()
}).strict();

export const recalibrateRequestSchema = z.object({
  applyHiddenColumns: z.boolean().optional(),
  updateSavedAssets: z.boolean().optional(),
  refreshSemantics: z.boolean().optional(),
  regenerateRecommendations: z.boolean().optional(),
  generateDraft: z.boolean().optional(),
  useAi: z.boolean().optional(),
  dashboardIds: z.array(z.string().uuid()).max(50).optional()
}).strict();

export interface RecalibrateOptions {
  applyHiddenColumns?: boolean;
  updateSavedAssets?: boolean;
  refreshSemantics?: boolean;
  regenerateRecommendations?: boolean;
  generateDraft?: boolean;
  useAi?: boolean;
}

export interface RecalibrateDashboardResult {
  dashboardId: string;
  dashboardName: string;
  revisionId: string | null;
  hiddenFieldsUpdated: number;
  widgetsScanned: number;
  widgetsUpdated: number;
  widgetsValidated: number;
  widgetsFailed: Array<{ widgetId: string; title: string; error: string }>;
  reportsScanned: number;
  reportsUpdated: number;
  reportsFailed: Array<{ reportId: string; name: string; error: string }>;
  skippedSqlAssets: number;
  semanticRefreshed: boolean;
  recommendationsCount?: number;
  draftGenerated?: { pagesCreated: number; widgetsCreated: number; reportsCreated: number };
}

export async function getDataSourceRulesetPayload(dataSourceId: string) {
  const ds = await prisma.dataSource.findUnique({
    where: { id: dataSourceId },
    select: {
      id: true,
      name: true,
      database: true,
      domainHint: true,
      currencySymbol: true,
      aiExternalConsent: true,
      domainContext: true,
      rulesetJson: true,
      models: {
        where: { isVisible: true },
        select: {
          name: true,
          displayName: true,
          fields: {
            select: { name: true, type: true, isVisible: true, semanticRole: true },
            orderBy: { name: 'asc' }
          }
        },
        orderBy: { name: 'asc' }
      },
      dashboards: {
        select: { id: true, name: true, updatedAt: true },
        orderBy: { name: 'asc' }
      }
    }
  });
  if (!ds) throw new Error('Data source not found.');
  return {
    dataSourceId: ds.id,
    name: ds.name,
    database: ds.database,
    domainHint: ds.domainHint,
    currencySymbol: ds.currencySymbol,
    aiExternalConsent: ds.aiExternalConsent,
    domainContext: ds.domainContext ?? '',
    ruleset: parseDataSourceRuleset(ds.rulesetJson),
    models: ds.models,
    dashboards: ds.dashboards
  };
}

export async function getDashboardDataSourceId(dashboardId: string): Promise<string> {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { dataSourceId: true }
  });
  if (!dashboard?.dataSourceId) {
    throw new Error('Connect a data source first.');
  }
  return dashboard.dataSourceId;
}

export async function saveDataSourceRuleset(
  dataSourceId: string,
  userId: string,
  payload: {
    domainContext?: string | null;
    ruleset: unknown;
    applyHiddenColumns?: boolean;
  }
) {
  const parsedRuleset = dataSourceRulesetSchema.parse(payload.ruleset);
  const existing = await prisma.dataSource.findUnique({
    where: { id: dataSourceId },
    select: { id: true, name: true }
  });
  if (!existing) throw new Error('Data source not found.');

  const hiddenFieldsUpdated = await prisma.$transaction(async tx => {
    await tx.dataSource.update({
      where: { id: dataSourceId },
      data: {
        ...(payload.domainContext !== undefined
          ? { domainContext: payload.domainContext?.trim() || null }
          : {}),
        rulesetJson: parsedRuleset as unknown as Prisma.InputJsonValue
      }
    });

    let hiddenCount = 0;
    if (payload.applyHiddenColumns && parsedRuleset.hiddenColumns.length > 0) {
      for (const hc of parsedRuleset.hiddenColumns) {
        const res = await tx.schemaField.updateMany({
          where: {
            name: hc.field,
            isVisible: true,
            schemaModel: {
              dataSourceId,
              name: hc.table
            }
          },
          data: { isVisible: false }
        });
        hiddenCount += res.count;
      }
    }
    return hiddenCount;
  });

  authorizedQueryCache.invalidateDataSource(dataSourceId);
  resetQualityProfilerCache();

  await createAuditLog(
    userId,
    'SAVE_DATASOURCE_RULESET',
    `Saved ruleset for data source '${existing.name}' (${parsedRuleset.activeFilters.length} active filters, ${parsedRuleset.hiddenColumns.length} hidden rules, ${hiddenFieldsUpdated} fields newly hidden)`
  );

  const updated = await getDataSourceRulesetPayload(dataSourceId);
  return { ...updated, hiddenFieldsUpdated };
}

export async function parseRulesetConfigTextForSource(dataSourceId: string, rawText: string) {
  const ds = await prisma.dataSource.findUnique({
    where: { id: dataSourceId },
    select: {
      models: {
        select: {
          name: true,
          displayName: true,
          isVisible: true,
          fields: { select: { name: true, type: true, isVisible: true, semanticRole: true } }
        }
      }
    }
  });
  if (!ds) throw new Error('Data source not found.');
  return parseRulesetFromText(rawText, ds.models);
}

export async function suggestRulesetForSource(dataSourceId: string) {
  return suggestRulesetFromSchema(dataSourceId);
}

function buildCanonicalReplacementMap(ruleset: DataSourceRuleset): Map<string, { table: string; field: string }> {
  const map = new Map<string, { table: string; field: string }>();
  for (const c of ruleset.canonicalColumns) {
    if (!c.preferredOver) continue;
    if (c.preferredOver.includes('.')) {
      map.set(c.preferredOver, { table: c.table, field: c.field });
    } else {
      map.set(`${c.table}.${c.preferredOver}`, { table: c.table, field: c.field });
    }
  }
  return map;
}

function upgradeWidgetConfigWithRuleset(
  rawConfig: WidgetQueryConfig,
  replacements: Map<string, { table: string; field: string }>,
  validFieldKeys: Set<string>,
  defaultIsoCurrency?: string,
  rowCurrencyTables?: Set<string>
): { config: WidgetQueryConfig; changed: boolean } {
  let changed = false;
  const config: WidgetQueryConfig = structuredClone(rawConfig);
  const joinedTables = new Set<string>([config.baseTable, ...(config.joins ?? []).map(j => j.relatedTable)]);

  const maybeReplace = (table: string, field: string): { table: string; field: string } | null => {
    const rep = replacements.get(`${table}.${field}`);
    if (!rep) return null;
    if (!joinedTables.has(rep.table)) return null;
    if (!validFieldKeys.has(`${rep.table}.${rep.field}`)) return null;
    return rep;
  };

  if (config.metrics?.length) {
    config.metrics = config.metrics.map(m => {
      const rep = maybeReplace(m.table, m.field);
      if (!rep) return m;
      changed = true;
      return { ...m, table: rep.table, field: rep.field };
    });
  }
  if (config.dimensions?.length) {
    config.dimensions = config.dimensions.map(d => {
      const rep = maybeReplace(d.table, d.field);
      if (!rep) return d;
      changed = true;
      return { ...d, table: rep.table, field: rep.field };
    });
  }
  if (config.sortBy && config.sortBy.includes('.')) {
    const [st, sf] = config.sortBy.split('.');
    const rep = maybeReplace(st, sf);
    if (rep) {
      config.sortBy = `${rep.table}.${rep.field}`;
      changed = true;
    }
  }

  // Inherit DataSource default ISO currency for monetary widgets missing explicit scope
  if (!config.currencyCode && defaultIsoCurrency && config.metrics?.length) {
    const hasMoneyAgg = config.metrics.some(m => {
      const fn = (m.function || 'NONE').toUpperCase();
      if (!['SUM', 'AVG', 'MIN', 'MAX'].includes(fn)) return false;
      const isMoneyField =
        m.format === 'currency' ||
        /amount|price|cost|revenue|salary|tax|discount|balance|budget|profit|spend|income/i.test(m.field);
      return isMoneyField && (!rowCurrencyTables || rowCurrencyTables.has(m.table));
    });
    const hasCurrencyFilter = (config.filters ?? []).some(f => isCurrencyField(f.field) && f.operator === 'equals');
    const hasCurrencyGroup = (config.dimensions ?? []).some(
      d => isCurrencyField(d.field) && (!d.timeGrain || d.timeGrain === 'none')
    );
    if (hasMoneyAgg && !hasCurrencyFilter && !hasCurrencyGroup) {
      config.currencyCode = defaultIsoCurrency;
      changed = true;
    }
  }

  return { config, changed };
}

/**
 * Recalibrates a dashboard against its DataSource's saved ruleset and domainContext:
 * - Creates a DashboardRevision snapshot before updating saved pages
 * - Invalidates query & profiler caches
 * - Optionally hides ruleset hiddenColumns in SchemaField
 * - Upgrades deprecated columns on saved structured widgets/reports & re-validates them
 * - Optionally refreshes Semantic Discovery, Recommendations, and Draft Dashboard
 */
export async function recalibrateDashboard(
  dashboardId: string,
  userId: string,
  options: RecalibrateOptions = {}
): Promise<RecalibrateDashboardResult> {
  const {
    applyHiddenColumns = false,
    updateSavedAssets = true,
    refreshSemantics = true,
    regenerateRecommendations = true,
    generateDraft = false,
    useAi = true
  } = options;

  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    include: {
      dataSource: {
        include: {
          models: {
            include: { fields: true }
          }
        }
      },
      pages: {
        include: { widgets: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]
      },
      reports: true
    }
  });

  if (!dashboard) throw new Error('Dashboard not found.');
  if (!dashboard.dataSource) throw new Error('Connect a data source first.');

  const ds = dashboard.dataSource;
  const ruleset = parseDataSourceRuleset(ds.rulesetJson);

  // 1. Apply hidden columns if requested
  let hiddenFieldsUpdated = 0;
  if (applyHiddenColumns && ruleset.hiddenColumns.length > 0) {
    for (const hc of ruleset.hiddenColumns) {
      const res = await prisma.schemaField.updateMany({
        where: {
          name: hc.field,
          isVisible: true,
          schemaModel: {
            dataSourceId: ds.id,
            name: hc.table
          }
        },
        data: { isVisible: false }
      });
      hiddenFieldsUpdated += res.count;
    }
  }

  authorizedQueryCache.invalidateDataSource(ds.id);
  resetQualityProfilerCache();

  // Reload visible fields after potential visibility updates
  const visibleFields = await prisma.schemaField.findMany({
    where: {
      isVisible: true,
      schemaModel: { dataSourceId: ds.id, isVisible: true }
    },
    include: { schemaModel: true }
  });
  const validFieldKeys = new Set(visibleFields.map(f => `${f.schemaModel.name}.${f.name}`));
  const rowCurrencyTables = new Set(
    visibleFields.filter(f => isCurrencyField(f.name)).map(f => f.schemaModel.name)
  );
  const defaultIsoCurrency = resolveIsoCurrency(ds.currencySymbol);
  const replacements = buildCanonicalReplacementMap(ruleset);

  // 2. Snapshot published pages & recalibrate existing widgets/reports
  let revisionId: string | null = null;
  let widgetsScanned = 0;
  let widgetsUpdated = 0;
  let widgetsValidated = 0;
  const widgetsFailed: Array<{ widgetId: string; title: string; error: string }> = [];
  let reportsScanned = 0;
  let reportsUpdated = 0;
  const reportsFailed: Array<{ reportId: string; name: string; error: string }> = [];
  let skippedSqlAssets = 0;

  if (updateSavedAssets) {
    revisionId = await prisma.$transaction(async tx => {
      return snapshotDashboardPages(tx, dashboardId, userId, 'before-ruleset-recalibration', true);
    });

    for (const page of dashboard.pages) {
      for (const widget of page.widgets) {
        widgetsScanned++;
        let parsedConfig: WidgetQueryConfig;
        try {
          parsedConfig = JSON.parse(widget.queryConfigJson) as WidgetQueryConfig;
        } catch {
          widgetsFailed.push({ widgetId: widget.id, title: widget.title, error: 'Invalid widget query JSON' });
          continue;
        }

        if (parsedConfig.customSql?.trim()) {
          skippedSqlAssets++;
          continue;
        }

        const { config: upgraded, changed } = upgradeWidgetConfigWithRuleset(
          parsedConfig,
          replacements,
          validFieldKeys,
          defaultIsoCurrency,
          rowCurrencyTables
        );
        if (changed) {
          await prisma.dashboardWidget.update({
            where: { id: widget.id },
            data: { queryConfigJson: JSON.stringify(upgraded) }
          });
          widgetsUpdated++;
        }

        try {
          await prepareWidgetCsv(dashboardId, upgraded, { widgetType: widget.type });
          widgetsValidated++;
        } catch (err) {
          widgetsFailed.push({
            widgetId: widget.id,
            title: widget.title,
            error: err instanceof Error ? err.message : 'Widget validation failed'
          });
        }
      }
    }

    for (const report of dashboard.reports) {
      reportsScanned++;
      if (report.customSql?.trim()) {
        skippedSqlAssets++;
        continue;
      }
      let cols: Array<{ table: string; field: string; alias?: string; function?: string; measureRevisionId?: string }>;
      try {
        cols = JSON.parse(report.columnsJson || '[]');
      } catch {
        reportsFailed.push({ reportId: report.id, name: report.name, error: 'Invalid report columns JSON' });
        continue;
      }

      let joins: Array<{ relatedTable: string }> = [];
      try {
        joins = JSON.parse(report.joinsJson || '[]');
      } catch {
        // handled by prepareReportRecords
      }
      const joinedSet = new Set([report.baseTable, ...joins.map(j => j.relatedTable)]);
      let colChanged = false;
      const nextCols = cols.map(c => {
        if (c.measureRevisionId) return c;
        const rep = replacements.get(`${c.table}.${c.field}`);
        if (rep && joinedSet.has(rep.table) && validFieldKeys.has(`${rep.table}.${rep.field}`)) {
          colChanged = true;
          return { ...c, table: rep.table, field: rep.field };
        }
        return c;
      });

      let nextSort = report.defaultSortColumn;
      if (nextSort && nextSort.includes('.')) {
        const rep = replacements.get(nextSort);
        if (rep && joinedSet.has(rep.table) && validFieldKeys.has(`${rep.table}.${rep.field}`)) {
          nextSort = `${rep.table}.${rep.field}`;
          colChanged = true;
        }
      }

      if (colChanged) {
        await prisma.report.update({
          where: { id: report.id },
          data: {
            columnsJson: JSON.stringify(nextCols),
            ...(nextSort !== report.defaultSortColumn ? { defaultSortColumn: nextSort } : {})
          }
        });
        reportsUpdated++;
      }

      try {
        await prepareReportRecords(
          {
            dashboardId,
            baseTable: report.baseTable,
            columnsJson: colChanged ? JSON.stringify(nextCols) : report.columnsJson,
            joinsJson: report.joinsJson,
            filtersJson: report.filtersJson,
            defaultSortColumn: nextSort,
            defaultSortOrder: report.defaultSortOrder
          },
          { page: 1, limit: 1 }
        );
      } catch (err) {
        reportsFailed.push({
          reportId: report.id,
          name: report.name,
          error: err instanceof Error ? err.message : 'Report validation failed'
        });
      }
    }
  }

  // 3. Refresh Semantic Discovery + Recommendations + Draft if requested
  let semanticRefreshed = false;
  if (refreshSemantics && visibleFields.length > 0) {
    await discoverSemanticCatalog(dashboardId, { useAi: useAi && Boolean(ds.aiExternalConsent) });
    semanticRefreshed = true;
  }

  let recommendationsCount: number | undefined;
  let draftGenerated: { pagesCreated: number; widgetsCreated: number; reportsCreated: number } | undefined;

  if (regenerateRecommendations && visibleFields.length > 0) {
    const recRes = await generateRecommendations(dashboardId, { useAi: useAi && Boolean(ds.aiExternalConsent) });
    recommendationsCount = recRes.recommendations.length;

    if (generateDraft) {
      const pendingOrAccepted = recRes.recommendations.filter(r => r.status === 'pending' || r.status === 'accepted');
      if (pendingOrAccepted.length > 0) {
        await prisma.dashboardRecommendation.updateMany({
          where: { dashboardId, status: 'pending' },
          data: { status: 'accepted', reviewedById: userId, reviewedAt: new Date() }
        });
        draftGenerated = await generateDraftFromRecommendations(dashboardId, userId);
      }
    }
  }

  await createAuditLog(
    userId,
    'RECALIBRATE_DASHBOARD',
    `Recalibrated dashboard '${dashboard.name}' (${widgetsValidated}/${widgetsScanned} widgets validated, ${widgetsUpdated} updated, ${reportsUpdated} reports updated)`
  );

  return {
    dashboardId,
    dashboardName: dashboard.name,
    revisionId,
    hiddenFieldsUpdated,
    widgetsScanned,
    widgetsUpdated,
    widgetsValidated,
    widgetsFailed,
    reportsScanned,
    reportsUpdated,
    reportsFailed,
    skippedSqlAssets,
    semanticRefreshed,
    ...(recommendationsCount !== undefined ? { recommendationsCount } : {}),
    ...(draftGenerated ? { draftGenerated } : {})
  };
}

export async function recalibrateDataSourceDashboards(
  dataSourceId: string,
  userId: string,
  options: RecalibrateOptions & { dashboardIds?: string[] } = {}
) {
  const dashboards = await prisma.dashboard.findMany({
    where: {
      dataSourceId,
      ...(options.dashboardIds?.length ? { id: { in: options.dashboardIds } } : {})
    },
    select: { id: true, name: true },
    orderBy: { createdAt: 'asc' }
  });

  if (dashboards.length === 0) {
    return { dataSourceId, results: [] as RecalibrateDashboardResult[] };
  }

  const results: RecalibrateDashboardResult[] = [];
  // Only apply hidden columns once on the first dashboard
  for (let i = 0; i < dashboards.length; i++) {
    const res = await recalibrateDashboard(dashboards[i].id, userId, {
      ...options,
      applyHiddenColumns: i === 0 ? options.applyHiddenColumns : false
    });
    results.push(res);
  }

  return { dataSourceId, results };
}
