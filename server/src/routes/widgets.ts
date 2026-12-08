import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken, requireDashboardAccess, AuthenticatedRequest } from '../middleware/auth.js';
import { executeWidgetQuery, getSlicerDistinctValues, prepareWidgetCsv } from '../services/biQuery.js';
import { createAuditLog } from '../services/audit.js';
import { sendCsv } from '../services/csv.js';
import { widgetFilterSchema, widgetQueryConfigSchema } from '../lib/widgetConfig.js';

const router = Router();

router.use(authenticateToken);

const runtimeSchema = z
  .object({
    page: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(50000).optional(),
    search: z.string().optional(),
    sortBy: z.string().optional(),
    sortOrder: z.enum(['ASC', 'DESC']).optional(),
    slicers: z.array(widgetFilterSchema).optional(),
    crossFilters: z.array(widgetFilterSchema).optional(),
    includeTotal: z.boolean().optional(),
    includeComparison: z.boolean().optional()
  })
  .optional();

// POST /api/widgets/query - Execute a single BI widget query
router.post('/query', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const schema = z.object({
    dashboardId: z.string().min(1),
    queryConfig: widgetQueryConfigSchema,
    runtime: runtimeSchema
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid widget query payload', details: parsed.error.flatten() });
  }

  try {
    const result = await executeWidgetQuery(
      parsed.data.dashboardId,
      parsed.data.queryConfig,
      parsed.data.runtime || {}
    );
    return res.json(result);
  } catch (error: any) {
    console.error('Widget query error:', error);
    return res.status(400).json({ error: error.message || 'Failed to execute widget query' });
  }
});

// POST /api/widgets/query-batch - Execute multiple widgets for a dashboard page in parallel
router.post('/query-batch', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const schema = z.object({
    dashboardId: z.string().min(1),
    widgets: z.array(
      z.object({
        id: z.string().min(1),
        queryConfig: widgetQueryConfigSchema,
        runtime: runtimeSchema
      })
    ),
    runtime: runtimeSchema
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid batch query payload' });
  }

  const { dashboardId, widgets, runtime } = parsed.data;
  const results: Record<string, any> = {};

  await Promise.all(
    widgets.map(async (w) => {
      try {
        const mergedRuntime = {
          ...(runtime || {}),
          ...(w.runtime || {}),
          crossFilters: (runtime?.crossFilters || []).filter(
            (cf: any) => !cf.sourceWidgetId || cf.sourceWidgetId !== w.id
          )
        };
        results[w.id] = await executeWidgetQuery(dashboardId, w.queryConfig, mergedRuntime);
      } catch (err: any) {
        results[w.id] = { data: [], columns: [], totalCount: 0, error: err.message || 'Query failed' };
      }
    })
  );

  return res.json({ results });
});

// POST /api/widgets/slicer-options - Fetch distinct values for a slicer filter
router.post('/slicer-options', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const schema = z.object({
    dashboardId: z.string().min(1),
    table: z.string().min(1),
    field: z.string().min(1),
    search: z.string().optional(),
    limit: z.number().int().min(1).max(200).optional()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'dashboardId, table, and field are required' });
  }

  try {
    const values = await getSlicerDistinctValues(
      parsed.data.dashboardId,
      parsed.data.table,
      parsed.data.field,
      parsed.data.search || '',
      parsed.data.limit || 100
    );
    return res.json({ values });
  } catch (error: any) {
    console.error('Slicer options error:', error);
    return res.status(400).json({ error: error.message || 'Failed to load slicer options' });
  }
});

// POST /api/widgets/export - Export a widget's query result to CSV
router.post('/export', requireDashboardAccess('export'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const schema = z.object({
    dashboardId: z.string().min(1),
    title: z.string().optional(),
    queryConfig: widgetQueryConfigSchema,
    runtime: runtimeSchema
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid export payload' });
  }

  try {
    const query = await prepareWidgetCsv(parsed.data.dashboardId, parsed.data.queryConfig, parsed.data.runtime);
    if (!query.columns.length) {
      return res.status(400).json({ error: 'No columns available to export' });
    }

    const safeTitle = (parsed.data.title || parsed.data.queryConfig.baseTable)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_');
    await sendCsv(res, query, `${safeTitle}_export.csv`, rowCount => createAuditLog(
      req.user!.id,
      'EXPORT_CSV',
      `User ${req.user!.email} exported ${rowCount} records from widget '${parsed.data.title || safeTitle}' in dashboard ${parsed.data.dashboardId}`,
      req.ip
    ));
  } catch (error: any) {
    console.error('Widget export error:', error);
    return res.status(400).json({ error: error.message || 'Failed to export widget data' });
  }
});

export default router;
