import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken, requireDashboardAccess, AuthenticatedRequest } from '../middleware/auth.js';
import { executeWidgetQuery, getSlicerDistinctValues } from '../services/biQuery.js';
import { createAuditLog } from '../services/audit.js';

const router = Router();

router.use(authenticateToken);

const filterSchema = z.object({
  table: z.string().min(1),
  field: z.string().min(1),
  operator: z.enum([
    'equals',
    'notEquals',
    'contains',
    'greaterThan',
    'lessThan',
    'between',
    'in',
    'isNull',
    'isNotNull'
  ]),
  value: z.any().optional(),
  valueTo: z.any().optional(),
  sourceWidgetId: z.string().optional()
});

const queryConfigSchema = z.object({
  baseTable: z.string().min(1),
  customSql: z.string().optional(),
  valueField: z.string().optional(),
  labelField: z.string().optional(),
  joins: z
    .array(
      z.object({
        type: z.enum(['LEFT', 'INNER']).default('LEFT'),
        fromTable: z.string().optional(),
        fromColumn: z.string().min(1),
        relatedTable: z.string().min(1),
        toColumn: z.string().min(1)
      })
    )
    .optional(),
  dimensions: z
    .array(
      z.object({
        key: z.string().min(1),
        table: z.string().min(1),
        field: z.string().min(1),
        label: z.string().optional(),
        timeGrain: z.enum(['none', 'day', 'week', 'month', 'quarter', 'year']).optional()
      })
    )
    .optional(),
  metrics: z
    .array(
      z.object({
        key: z.string().min(1),
        table: z.string().min(1),
        field: z.string().min(1),
        label: z.string().optional(),
        function: z.enum(['SUM', 'COUNT', 'COUNT_DISTINCT', 'AVG', 'MIN', 'MAX', 'NONE']),
        format: z.string().optional()
      })
    )
    .optional(),
  filters: z.array(filterSchema).optional(),
  sortBy: z.string().optional(),
  sortOrder: z.enum(['ASC', 'DESC']).optional(),
  limit: z.number().int().min(1).max(50000).optional(),
  dateField: z.object({ table: z.string().min(1), field: z.string().min(1) }).optional()
});

const runtimeSchema = z
  .object({
    page: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(50000).optional(),
    search: z.string().optional(),
    sortBy: z.string().optional(),
    sortOrder: z.enum(['ASC', 'DESC']).optional(),
    slicers: z.array(filterSchema).optional(),
    crossFilters: z.array(filterSchema).optional(),
    includeTotal: z.boolean().optional(),
    includeComparison: z.boolean().optional()
  })
  .optional();

// POST /api/widgets/query - Execute a single BI widget query
router.post('/query', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const schema = z.object({
    dashboardId: z.string().min(1),
    queryConfig: queryConfigSchema,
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
        queryConfig: queryConfigSchema,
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
    queryConfig: queryConfigSchema,
    runtime: runtimeSchema
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid export payload' });
  }

  try {
    const result = await executeWidgetQuery(parsed.data.dashboardId, parsed.data.queryConfig, {
      ...(parsed.data.runtime || {}),
      page: 1,
      limit: 50000,
      includeTotal: false
    });

    const { data, columns } = result;
    if (columns.length === 0) {
      return res.status(400).json({ error: 'No columns available to export' });
    }

    const csvHeaders = columns.map(c => `"${c.displayName.replace(/"/g, '""')}"`).join(',');
    const csvRows = data.map(row =>
      columns
        .map(col => {
          const val = row[col.key];
          if (val === null || val === undefined) return '""';
          if (val instanceof Date) return `"${val.toISOString()}"`;
          return `"${String(val).replace(/"/g, '""')}"`;
        })
        .join(',')
    );

    const csvContent = [csvHeaders, ...csvRows].join('\n');
    const safeTitle = (parsed.data.title || parsed.data.queryConfig.baseTable)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_');

    await createAuditLog(
      req.user!.id,
      'EXPORT_CSV',
      `User ${req.user!.email} exported ${data.length} records from widget '${parsed.data.title || safeTitle}' in dashboard ${parsed.data.dashboardId}`,
      req.ip
    );

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}_export.csv"`);
    return res.send(csvContent);
  } catch (error: any) {
    console.error('Widget export error:', error);
    return res.status(400).json({ error: error.message || 'Failed to export widget data' });
  }
});

export default router;
