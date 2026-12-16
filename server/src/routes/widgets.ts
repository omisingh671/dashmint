import { Router, Response } from 'express';
import { GlobalRole } from '@prisma/client';
import { z } from 'zod';
import { authenticateToken, getDashboardRowFiltersForUser, requireDashboardAccess, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import prisma from '../lib/prisma.js';
import {
  executeWidgetQuery, getSlicerDistinctValues, loadDashboardWidgetMetadata, prepareWidgetCsv, previewWidgetSql, WidgetFilterApplicabilityError,
  type PrefetchedWidgetMetadata, type WidgetQueryConfig, type WidgetRuntimeParams, type WidgetQueryResult
} from '../services/biQuery.js';
import { isQueryTimeoutError, QueryCancelledError } from '../lib/customerMysql.js';
import { authorizedQueryCache } from '../services/queryCache.js';
import {
  buildDrillThroughDetailConfig,
  loadSavedWidgetPage, previewRuntimeSchema, resolveSavedWidget, SavedWidgetError,
  savedWidgetOptionsSchema, savedWidgetRuntimeSchema
} from '../services/savedWidgets.js';
import { createAuditLog } from '../services/audit.js';
import { sendCsv } from '../services/csv.js';
import { widgetPresentationSchema, widgetQueryConfigSchema } from '../lib/widgetConfig.js';
import { CurrencyScopeError } from '../services/currencyScope.js';
import { parseDataSourceRuleset, RulesetGrainError } from '../services/dataSourceRuleset.js';
import { SqlKpiReviewRequired, WidgetSortError, SqlWidgetFilterError } from '../services/customSql.js';
import { restrictedSqlError } from '../services/restrictedSql.js';
import { MeasureReviewRequired } from '../services/semanticMeasures.js';
import { SqlParameterError } from '../lib/sqlParameters.js';

const router = Router();
router.use(authenticateToken);

const author = requireGlobalRole([GlobalRole.SUPER_ADMIN]);
const identifier = z.string().min(1);
const batchLimit = 64;
const batchConcurrency = 4;
const savedPage = z.object({ dashboardId: identifier, pageId: identifier }).strict();
const savedRequest = savedPage.extend({ widgetId: identifier, runtime: savedWidgetRuntimeSchema });
const previewRequest = z.object({
  dashboardId: identifier, title: z.string().optional(), queryConfig: widgetQueryConfigSchema, runtime: previewRuntimeSchema,
  presentation: widgetPresentationSchema.optional()
}).strict();

function widgetError(req: AuthenticatedRequest, error: unknown, fallback: string) {
  if (error instanceof QueryCancelledError) return error.message;
  if (isQueryTimeoutError(error)) return 'The query exceeded the database execution timeout. Narrow your filters or try a smaller date window.';
  const sourceError = restrictedSqlError(error);
  if (sourceError) return req.user?.globalRole === GlobalRole.SUPER_ADMIN
    ? sourceError.message : 'This SQL widget requires source review by a super admin.';
  if (error instanceof SavedWidgetError || error instanceof WidgetFilterApplicabilityError ||
      error instanceof CurrencyScopeError || error instanceof RulesetGrainError || error instanceof SqlKpiReviewRequired || error instanceof WidgetSortError ||
      error instanceof MeasureReviewRequired || error instanceof SqlWidgetFilterError || error instanceof SqlParameterError) return error.message;
  if (req.user?.globalRole === GlobalRole.SUPER_ADMIN && error instanceof Error) return error.message;
  return fallback;
}

function widgetErrorCode(error: unknown, sourceCode?: string): string | undefined {
  if (sourceCode) return sourceCode;
  if (error instanceof QueryCancelledError) return 'QUERY_CANCELLED';
  if (isQueryTimeoutError(error)) return 'QUERY_TIMEOUT';
  if (error instanceof CurrencyScopeError) return 'CURRENCY_SCOPE';
  if (error instanceof RulesetGrainError) return 'GRAIN_REQUIRED';
  if (error instanceof WidgetFilterApplicabilityError || error instanceof SqlWidgetFilterError) return 'FILTER_INVALID';
  if (error instanceof WidgetSortError) return 'SORT_INVALID';
  if (error instanceof MeasureReviewRequired || error instanceof SqlKpiReviewRequired) return 'CALCULATION_INVALID';
  if (error instanceof SavedWidgetError && error.status === 403) return 'PERMISSION_DENIED';
  return undefined;
}

function failure(req: AuthenticatedRequest, res: Response, error: unknown, fallback: string) {
  if (error instanceof QueryCancelledError && (res.writableEnded || res.destroyed)) {
    return;
  }
  const sourceError = restrictedSqlError(error);
  if (!sourceError && !(error instanceof QueryCancelledError || error instanceof SavedWidgetError || error instanceof SqlKpiReviewRequired || error instanceof WidgetSortError)) {
    console.error('Widget operation failed:', error);
  }
  const status = error instanceof QueryCancelledError
    ? 499
    : isQueryTimeoutError(error)
      ? 504
      : error instanceof SavedWidgetError
        ? error.status
        : 400;
  const code = widgetErrorCode(error, sourceError?.code);
  return res.status(status).json({ error: widgetError(req, error, fallback), ...(code && { code }) });
}

function attachRequestAbort(res: Response) {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.once('close', onClose);
  return {
    signal: controller.signal,
    cleanup: () => res.off('close', onClose)
  };
}

async function resolvePrincipalPolicyKey(req: AuthenticatedRequest, dashboardId: string): Promise<string> {
  if (req.user!.globalRole === GlobalRole.SUPER_ADMIN) return 'SUPER_ADMIN';
  const assignment = await prisma.dashboardAssignment.findUnique({
    where: { userId_dashboardId: { userId: req.user!.id, dashboardId } },
    select: { permissionsJson: true }
  });
  return assignment?.permissionsJson ?? 'NONE';
}

type BatchResult = WidgetQueryResult & { error?: string };

function executeVisibleWidget(req: AuthenticatedRequest, dashboardId: string, config: WidgetQueryConfig, runtime?: WidgetRuntimeParams) {
  return executeWidgetQuery(dashboardId, config, {
    ...runtime, inspectPrivateFilters: req.user?.globalRole === GlobalRole.SUPER_ADMIN
  });
}

async function executeCachedSavedWidget(
  req: AuthenticatedRequest,
  dashboardId: string,
  pageId: string,
  widgetId: string,
  permissionsKey: string,
  metadata: PrefetchedWidgetMetadata,
  queryConfig: WidgetQueryConfig,
  runtime: WidgetRuntimeParams
): Promise<WidgetQueryResult> {
  if (queryConfig.customSql?.trim()) {
    return executeVisibleWidget(req, dashboardId, queryConfig, { ...runtime, metadata });
  }
  const { signal: _sig, metadata: _meta, ...cacheableRuntime } = runtime;
  const cacheKey = authorizedQueryCache.buildKey({
    userId: req.user!.id,
    globalRole: req.user!.globalRole,
    permissionsKey,
    inspectPrivateFilters: req.user!.globalRole === GlobalRole.SUPER_ADMIN,
    dashboardId,
    dataSourceId: metadata.dataSourceId,
    lastSyncedAt: metadata.lastSyncedAt,
    pageId,
    widgetId,
    measureRevisionId: queryConfig.measureRevisionId ?? null,
    sqlTemplateRevisionId: queryConfig.sqlTemplateRevisionId ?? null,
    queryConfig,
    runtime: cacheableRuntime
  });
  return authorizedQueryCache.getOrLoad(
    cacheKey,
    { dashboardId, dataSourceId: metadata.dataSourceId },
    () => executeVisibleWidget(req, dashboardId, queryConfig, { ...runtime, metadata }),
    { signal: runtime.signal }
  );
}

async function executeBatch<T extends { id: string }>(
  req: AuthenticatedRequest,
  widgets: T[],
  execute: (widget: T) => Promise<WidgetQueryResult>
): Promise<Record<string, BatchResult>> {
  const run = async (widget: T) => {
    let result: BatchResult;
    try {
      result = await execute(widget);
    } catch (error) {
      result = { data: [], columns: [], totalCount: 0, error: widgetError(req, error, 'This widget is unavailable. Refresh the dashboard or ask a super admin to review it.') };
    }
    return [widget.id, result] as const;
  };
  const entries: Array<readonly [string, BatchResult]> = [];
  for (let index = 0; index < widgets.length; index += batchConcurrency) {
    if (req.socket.destroyed) break;
    entries.push(...await Promise.all(widgets.slice(index, index + batchConcurrency).map(run)));
  }
  return Object.fromEntries(entries);
}

async function exportWidget(
  req: AuthenticatedRequest, res: Response, dashboardId: string, title: string,
  queryConfig: WidgetQueryConfig, runtime?: WidgetRuntimeParams
) {
  const query = await prepareWidgetCsv(dashboardId, queryConfig, runtime);
  if (!query.columns.length) throw new SavedWidgetError('No columns available to export.');
  const safeTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'widget';
  await sendCsv(res, query, `${safeTitle}_export.csv`, rowCount => createAuditLog(
    req.user!.id, 'EXPORT_CSV',
    `User ${req.user!.email} exported ${rowCount} records from widget '${title}' in dashboard ${dashboardId}`, req.ip
  ));
}

router.post('/query', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = savedRequest.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply a dashboard, page and saved widget ID.' });
  const abort = attachRequestAbort(res);
  try {
    const { dashboardId, pageId, widgetId, runtime } = parsed.data;
    const [pageObj, metadata, permissionsKey, rowFilters] = await Promise.all([
      loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN),
      loadDashboardWidgetMetadata(dashboardId),
      resolvePrincipalPolicyKey(req, dashboardId),
      getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, dashboardId)
    ]);
    const saved = resolveSavedWidget(pageObj, widgetId, runtime);
    const result = await executeCachedSavedWidget(
      req, dashboardId, pageId, widgetId, permissionsKey, metadata, saved.queryConfig, { ...saved.runtime, rowFilters, signal: abort.signal }
    );
    return res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    return failure(req, res, error, 'Could not load the saved widget.');
  } finally {
    abort.cleanup();
  }
});

router.post('/query-batch', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = savedPage.extend({
    widgets: z.array(z.object({ id: identifier, runtime: savedWidgetOptionsSchema.optional() }).strict()).max(batchLimit),
    runtime: savedWidgetRuntimeSchema
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply a dashboard, page and saved widget IDs.' });
  const { dashboardId, pageId, widgets, runtime } = parsed.data;
  const abort = attachRequestAbort(res);
  try {
    const [page, metadata, permissionsKey, rowFilters] = await Promise.all([
      loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN),
      loadDashboardWidgetMetadata(dashboardId),
      resolvePrincipalPolicyKey(req, dashboardId),
      getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, dashboardId)
    ]);
    const results = await executeBatch(req, widgets, widget => {
      const saved = resolveSavedWidget(page, widget.id, { ...runtime, ...widget.runtime });
      return executeCachedSavedWidget(
        req, dashboardId, pageId, widget.id, permissionsKey, metadata, saved.queryConfig, { ...saved.runtime, rowFilters, signal: abort.signal }
      );
    });
    if (abort.signal.aborted && (res.writableEnded || res.destroyed)) return;
    return res.set('Cache-Control', 'no-store').json({ results });
  } catch (error) {
    return failure(req, res, error, 'Could not load the saved dashboard page.');
  } finally {
    abort.cleanup();
  }
});

router.post('/slicer-options', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = savedPage.extend({
    slicerId: identifier, search: z.string().optional(), limit: z.number().int().min(1).max(200).default(100)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply a dashboard, page and saved slicer ID.' });
  try {
    const { dashboardId, pageId, slicerId, search, limit } = parsed.data;
    const page = await loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN);
    const slicer = page.slicers.find(candidate => candidate.id === slicerId && candidate.type === 'dropdown');
    if (!slicer) throw new SavedWidgetError('Saved dropdown filter not found.', 404);
    const values = await getSlicerDistinctValues(dashboardId, slicer.table, slicer.field, search || '', limit);
    return res.json({ values });
  } catch (error) {
    return failure(req, res, error, 'Could not load options for the saved filter.');
  }
});

router.post('/export', requireDashboardAccess('export', 'read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = savedRequest.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply a dashboard, page and saved widget ID.' });
  try {
    const { dashboardId, pageId, widgetId, runtime } = parsed.data;
    const [savedPageObj, rowFilters] = await Promise.all([
      loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN),
      getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, dashboardId)
    ]);
    const saved = resolveSavedWidget(savedPageObj, widgetId, runtime);
    await exportWidget(req, res, dashboardId, saved.title, saved.queryConfig, { ...saved.runtime, rowFilters });
  } catch (error) {
    return failure(req, res, error, 'Could not export this saved widget. Try refreshing the dashboard.');
  }
});

router.post('/drill-through', requireDashboardAccess('detail', 'read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = savedRequest.extend({
    clickedValue: z.string().max(200).optional(),
    page: z.number().int().min(1).default(1),
    limit: z.number().int().min(1).max(100).default(25)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply a dashboard, page, and saved widget ID for drill-through.' });
  try {
    const { dashboardId, pageId, widgetId, runtime, clickedValue, page: pageNum, limit } = parsed.data;
    const [savedPageObj, rowFilters] = await Promise.all([
      loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN),
      getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, dashboardId)
    ]);
    const saved = resolveSavedWidget(savedPageObj, widgetId, runtime);
    const detailConfig = await buildDrillThroughDetailConfig(dashboardId, saved.queryConfig, clickedValue);
    const result = await executeVisibleWidget(req, dashboardId, detailConfig, {
      ...saved.runtime,
      rowFilters,
      widgetType: 'table',
      page: pageNum,
      limit,
      includeTotal: true,
      sortBy: detailConfig.sortBy,
      sortOrder: detailConfig.sortOrder
    });
    return res.set('Cache-Control', 'no-store').json({
      title: saved.title,
      baseTable: detailConfig.baseTable,
      page: pageNum,
      limit,
      ...result
    });
  } catch (error) {
    return failure(req, res, error, 'Could not load underlying detail rows.');
  }
});

router.post('/preview', author, async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = previewRequest.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid widget preview payload.' });
  try {
    const { dashboardId, queryConfig, runtime, presentation } = parsed.data;
    const result = await executeVisibleWidget(req, dashboardId, queryConfig, { ...runtime, ...presentation });
    return res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    return failure(req, res, error, 'Could not preview the widget.');
  }
});

router.post('/preview/sql', author, async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = previewRequest.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Fix the widget query configuration before requesting its SQL.' });
  try {
    const { dashboardId, queryConfig, presentation, runtime } = parsed.data;
    const query = await previewWidgetSql(dashboardId, queryConfig, { ...runtime, ...presentation });
    return res.set('Cache-Control', 'no-store').json(query);
  } catch (error) {
    return failure(req, res, error, 'Could not generate SQL for the widget.');
  }
});

router.post('/preview/batch', author, async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = z.object({
    dashboardId: identifier,
    widgets: z.array(z.object({
      id: identifier, queryConfig: widgetQueryConfigSchema, runtime: previewRuntimeSchema,
      presentation: widgetPresentationSchema.optional()
    })).max(batchLimit),
    runtime: previewRuntimeSchema
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid widget batch preview payload.' });
  const { dashboardId, widgets, runtime } = parsed.data;
  const abort = attachRequestAbort(res);
  try {
    const metadata = await loadDashboardWidgetMetadata(dashboardId);
    const results = await executeBatch(req, widgets, widget => executeVisibleWidget(req, dashboardId, widget.queryConfig, {
      ...runtime, ...widget.runtime, ...widget.presentation,
      metadata,
      signal: abort.signal,
      crossFilters: (widget.runtime?.crossFilters ?? runtime?.crossFilters)?.filter(filter => filter.sourceWidgetId !== widget.id)
    }));
    if (abort.signal.aborted && (res.writableEnded || res.destroyed)) return;
    return res.set('Cache-Control', 'no-store').json({ results });
  } catch (error) {
    return failure(req, res, error, 'Could not preview widget batch.');
  } finally {
    abort.cleanup();
  }
});

router.post('/preview/export', author, async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = previewRequest.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid widget preview export payload.' });
  try {
    const { dashboardId, queryConfig, title, runtime, presentation } = parsed.data;
    await exportWidget(req, res, dashboardId, title || queryConfig.baseTable, queryConfig, { ...runtime, ...presentation });
  } catch (error) {
    return failure(req, res, error, 'Could not export the widget preview.');
  }
});

// POST /api/widgets/inspect-sql - Return compiled SQL, bound params, and active ruleset traces for a saved widget (SUPER_ADMIN only)
router.post('/inspect-sql', author, async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = savedRequest.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply a dashboard, page and saved widget ID.' });

  try {
    const { dashboardId, pageId, widgetId, runtime } = parsed.data;
    const savedPageObj = await loadSavedWidgetPage(dashboardId, pageId, true);
    const saved = resolveSavedWidget(savedPageObj, widgetId, runtime);
    const dashboard = await prisma.dashboard.findUnique({
      where: { id: dashboardId },
      select: { dataSource: { select: { rulesetJson: true } } }
    });
    const ruleset = parseDataSourceRuleset(dashboard?.dataSource?.rulesetJson);

    const touchedTables = new Set<string>([
      saved.queryConfig.baseTable,
      ...(saved.queryConfig.joins || []).map(j => j.relatedTable)
    ]);

    const appliedRules: string[] = [];
    for (const rule of ruleset.activeFilters) {
      if (touchedTables.has(rule.table)) {
        appliedRules.push(
          `Filter: ${rule.table}.${rule.field} ${rule.operator}${rule.value !== undefined && rule.value !== null ? ` ${String(rule.value)}` : ''}`
        );
      }
    }
    for (const ex of ruleset.existsRules || []) {
      if (touchedTables.has(ex.table)) {
        appliedRules.push(
          `Availability EXISTS: ${ex.table} requires matching row in ${ex.targetTable}`
        );
      }
    }
    for (const reqGroup of ruleset.requiredGroupBy) {
      if (touchedTables.has(reqGroup.table)) {
        appliedRules.push(
          `Required Grain: group/filter ${reqGroup.table}.${reqGroup.field}${reqGroup.whenMetricField ? ` (for ${reqGroup.whenMetricField})` : ''}`
        );
      }
    }

    if (saved.queryConfig.customSql) {
      return res.set('Cache-Control', 'no-store').json({
        customSql: true,
        sql: saved.queryConfig.customSql,
        parameters: [],
        unappliedFilters: [],
        appliedRules
      });
    }

    const preview = await previewWidgetSql(dashboardId, saved.queryConfig, saved.runtime);
    return res.set('Cache-Control', 'no-store').json({
      customSql: false,
      sql: preview.sql,
      parameters: preview.parameters,
      unappliedFilters: preview.unappliedFilters,
      appliedRules
    });
  } catch (error) {
    return failure(req, res, error, 'Could not inspect SQL for this widget.');
  }
});

export default router;
