import { Router, Response } from 'express';
import { GlobalRole } from '@prisma/client';
import { z } from 'zod';
import { authenticateToken, requireDashboardAccess, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import {
  executeWidgetQuery, getSlicerDistinctValues, prepareWidgetCsv, previewWidgetSql, WidgetFilterApplicabilityError,
  type WidgetQueryConfig, type WidgetRuntimeParams, type WidgetQueryResult
} from '../services/biQuery.js';
import {
  loadSavedWidgetPage, previewRuntimeSchema, resolveSavedWidget, SavedWidgetError,
  savedWidgetOptionsSchema, savedWidgetRuntimeSchema
} from '../services/savedWidgets.js';
import { createAuditLog } from '../services/audit.js';
import { sendCsv } from '../services/csv.js';
import { widgetPresentationSchema, widgetQueryConfigSchema } from '../lib/widgetConfig.js';
import { CurrencyScopeError } from '../services/currencyScope.js';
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
  const sourceError = restrictedSqlError(error);
  if (sourceError) return req.user?.globalRole === GlobalRole.SUPER_ADMIN
    ? sourceError.message : 'This SQL widget requires source review by a super admin.';
  if (error instanceof SavedWidgetError || error instanceof WidgetFilterApplicabilityError ||
      error instanceof CurrencyScopeError || error instanceof SqlKpiReviewRequired || error instanceof WidgetSortError ||
      error instanceof MeasureReviewRequired || error instanceof SqlWidgetFilterError || error instanceof SqlParameterError) return error.message;
  if (req.user?.globalRole === GlobalRole.SUPER_ADMIN && error instanceof Error) return error.message;
  return fallback;
}

function failure(req: AuthenticatedRequest, res: Response, error: unknown, fallback: string) {
  const sourceError = restrictedSqlError(error);
  if (!sourceError && !(error instanceof SavedWidgetError || error instanceof SqlKpiReviewRequired || error instanceof WidgetSortError)) console.error('Widget operation failed:', error);
  const status = error instanceof SavedWidgetError ? error.status : 400;
  return res.status(status).json({ error: widgetError(req, error, fallback), ...(sourceError && { code: sourceError.code }) });
}

type BatchResult = WidgetQueryResult & { error?: string };

function executeVisibleWidget(req: AuthenticatedRequest, dashboardId: string, config: WidgetQueryConfig, runtime?: WidgetRuntimeParams) {
  return executeWidgetQuery(dashboardId, config, {
    ...runtime, inspectPrivateFilters: req.user?.globalRole === GlobalRole.SUPER_ADMIN
  });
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
  try {
    const { dashboardId, pageId, widgetId, runtime } = parsed.data;
    const saved = resolveSavedWidget(
      await loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN),
      widgetId,
      runtime
    );
    const result = await executeVisibleWidget(req, dashboardId, saved.queryConfig, saved.runtime);
    return res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    return failure(req, res, error, 'Could not load the saved widget.');
  }
});

router.post('/query-batch', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = savedPage.extend({
    widgets: z.array(z.object({ id: identifier, runtime: savedWidgetOptionsSchema.optional() }).strict()).max(batchLimit),
    runtime: savedWidgetRuntimeSchema
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply a dashboard, page and saved widget IDs.' });
  const { dashboardId, pageId, widgets, runtime } = parsed.data;
  try {
    const page = await loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN);
    const results = await executeBatch(req, widgets, widget => {
      const saved = resolveSavedWidget(page, widget.id, { ...runtime, ...widget.runtime });
      return executeVisibleWidget(req, dashboardId, saved.queryConfig, saved.runtime);
    });
    return res.set('Cache-Control', 'no-store').json({ results });
  } catch (error) {
    return failure(req, res, error, 'Could not load the saved dashboard page.');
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
    const saved = resolveSavedWidget(
      await loadSavedWidgetPage(dashboardId, pageId, req.user?.globalRole === GlobalRole.SUPER_ADMIN),
      widgetId,
      runtime
    );
    await exportWidget(req, res, dashboardId, saved.title, saved.queryConfig, saved.runtime);
  } catch (error) {
    return failure(req, res, error, 'Could not export this saved widget. Try refreshing the dashboard.');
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
  const results = await executeBatch(req, widgets, widget => executeVisibleWidget(req, dashboardId, widget.queryConfig, {
    ...runtime, ...widget.runtime, ...widget.presentation,
    crossFilters: (widget.runtime?.crossFilters ?? runtime?.crossFilters)?.filter(filter => filter.sourceWidgetId !== widget.id)
  }));
  return res.set('Cache-Control', 'no-store').json({ results });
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

export default router;
