import { Router, Response } from 'express';
import { z } from 'zod';
import { GlobalRole } from '@prisma/client';
import prisma from '../lib/prisma.js';
import {
  authenticateToken,
  requireGlobalRole,
  requireDashboardAccess,
  AuthenticatedRequest
} from '../middleware/auth.js';
import { createAuditLog } from '../services/audit.js';
import { assertSafeReadOnlySelectSql } from '../lib/sqlSafety.js';
import { widgetQueryConfigSchema } from '../lib/widgetConfig.js';
import { prepareWidgetCsv, type WidgetRuntimeParams } from '../services/biQuery.js';
import { readSavedWidgetConfig } from '../services/savedWidgets.js';
import { RestrictedSqlError } from '../services/restrictedSql.js';
import { authorizedQueryCache } from '../services/queryCache.js';

class WidgetConfigurationError extends Error {}

async function validateWidgetConfig(dashboardId: string, input: unknown, widgetType: string, visualInput: unknown): Promise<string> {
  try {
    const config: unknown = typeof input === 'string' ? JSON.parse(input) : input;
    const parsed = widgetQueryConfigSchema.safeParse(config);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new WidgetConfigurationError(`${issue.path.join('.') || 'Query configuration'}: ${issue.message}`);
    }
    const { data } = parsed;
    if (data.customSql?.trim()) {
      data.customSql = assertSafeReadOnlySelectSql(data.customSql);
    } else if (!data.dimensions?.length && !data.metrics?.length && !data.measureRevisionId) {
      throw new WidgetConfigurationError('Select at least one field or measure for this widget.');
    }
    const visual: unknown = typeof visualInput === 'string' ? JSON.parse(visualInput) : visualInput;
    const presentation: WidgetRuntimeParams = {
      widgetType,
      format: z.object({ format: z.string().optional() }).safeParse(visual).data?.format
    };
    const query = await prepareWidgetCsv(dashboardId, data, presentation);
    if (!query.columns.length) {
      throw new WidgetConfigurationError('The query must return at least one column.');
    }
    return JSON.stringify({ ...(config as Record<string, unknown>), ...(data.customSql ? { customSql: data.customSql } : {}) });
  } catch (error) {
    if (error instanceof WidgetConfigurationError || error instanceof RestrictedSqlError) throw error;
    throw new WidgetConfigurationError(error instanceof Error ? error.message : 'The widget query could not be validated.');
  }
}

const router = Router();

router.use(authenticateToken);

router.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.on('finish', () => {
      if (res.statusCode < 400) {
        const dashId = typeof req.body?.dashboardId === 'string' ? req.body.dashboardId : undefined;
        if (dashId) authorizedQueryCache.invalidateDashboard(dashId);
        else authorizedQueryCache.clear();
      }
    });
  }
  next();
});

const WIDGET_TYPES = ['kpi', 'bar', 'line', 'area', 'donut', 'table'] as const;

const toJsonText = (val: unknown, fallback: string) =>
  typeof val === 'string' ? val : JSON.stringify(val ?? JSON.parse(fallback));

// GET /api/pages/dashboard/:dashboardId - Fetch all visual pages and widgets for a dashboard
router.get(
  '/dashboard/:dashboardId',
  requireDashboardAccess('read'),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { dashboardId } = req.params;

    try {
      const isSuperAdmin = req.user!.globalRole === GlobalRole.SUPER_ADMIN;
      const pages = await prisma.dashboardPage.findMany({
        where: isSuperAdmin ? { dashboardId } : { dashboardId, isPublished: true },
        include: {
          widgets: {
            orderBy: { createdAt: 'asc' }
          }
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]
      });

      if (isSuperAdmin) return res.json(pages);
      return res.json(pages.map(page => ({
        ...page,
        widgets: page.widgets.map(widget => {
          const config = readSavedWidgetConfig(widget.queryConfigJson);
          const dimensions = config?.customSql ? undefined : config?.dimensions;
          return { ...widget, queryConfigJson: JSON.stringify({ dimensions }) };
        })
      })));
    } catch (error) {
      console.error('Fetch dashboard pages error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// POST /api/pages - Create a new dashboard page (SUPER_ADMIN only)
router.post(
  '/',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const schema = z.object({
      dashboardId: z.string().min(1),
      name: z.string().min(1).max(80),
      sortOrder: z.number().int().optional(),
      slicers: z.array(z.any()).optional()
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'dashboardId and name are required' });
    }

    try {
      const dashboard = await prisma.dashboard.findUnique({ where: { id: parsed.data.dashboardId } });
      if (!dashboard) {
        return res.status(404).json({ error: 'Dashboard not found' });
      }

      const count = await prisma.dashboardPage.count({ where: { dashboardId: parsed.data.dashboardId } });
      const page = await prisma.dashboardPage.create({
        data: {
          dashboardId: parsed.data.dashboardId,
          name: parsed.data.name.trim(),
          sortOrder: parsed.data.sortOrder ?? count,
          slicersJson: JSON.stringify(parsed.data.slicers || [])
        },
        include: { widgets: true }
      });

      await createAuditLog(
        req.user!.id,
        'CREATE_DASHBOARD_PAGE',
        `Created page '${page.name}' on dashboard ${dashboard.name}`,
        req.ip
      );

      return res.status(201).json(page);
    } catch (error) {
      console.error('Create dashboard page error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// PUT /api/pages/:pageId - Update page name, order, or slicers (SUPER_ADMIN only)
router.put(
  '/:pageId',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { pageId } = req.params;
    const { name, sortOrder, slicers, slicersJson } = req.body;

    try {
      const existing = await prisma.dashboardPage.findUnique({ where: { id: pageId } });
      if (!existing) {
        return res.status(404).json({ error: 'Dashboard page not found' });
      }

      const updated = await prisma.dashboardPage.update({
        where: { id: pageId },
        data: {
          name: name !== undefined ? String(name).trim() : existing.name,
          sortOrder: sortOrder !== undefined ? Number(sortOrder) : existing.sortOrder,
          slicersJson:
            slicersJson !== undefined
              ? toJsonText(slicersJson, '[]')
              : slicers !== undefined
                ? JSON.stringify(slicers)
                : existing.slicersJson
        },
        include: { widgets: { orderBy: { createdAt: 'asc' } } }
      });

      return res.json(updated);
    } catch (error) {
      console.error('Update dashboard page error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// DELETE /api/pages/:pageId - Delete page and its widgets (SUPER_ADMIN only)
router.delete(
  '/:pageId',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { pageId } = req.params;

    try {
      const existing = await prisma.dashboardPage.findUnique({ where: { id: pageId } });
      if (!existing) {
        return res.status(404).json({ error: 'Dashboard page not found' });
      }

      await prisma.dashboardPage.delete({ where: { id: pageId } });
      return res.json({ success: true });
    } catch (error) {
      console.error('Delete dashboard page error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// POST /api/pages/:pageId/widgets - Add widget to a dashboard page (SUPER_ADMIN only)
router.post(
  '/:pageId/widgets',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { pageId } = req.params;
    const schema = z.object({
      title: z.string().min(1).max(120),
      subtitle: z.string().optional().nullable(),
      type: z.enum(WIDGET_TYPES),
      layout: z.any().optional(),
      layoutJson: z.string().optional(),
      queryConfig: z.any().optional(),
      queryConfigJson: z.string().optional(),
      visualConfig: z.any().optional(),
      visualConfigJson: z.string().optional()
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid widget payload', details: parsed.error.flatten() });
    }

    try {
      const page = await prisma.dashboardPage.findUnique({ where: { id: pageId } });
      if (!page) {
        return res.status(404).json({ error: 'Dashboard page not found' });
      }

      const widgetCount = await prisma.dashboardWidget.count({ where: { pageId } });
      const defaultLayout = { colSpan: parsed.data.type === 'kpi' ? 3 : 6, height: 'md', order: widgetCount };

      const safeQueryConfigText = await validateWidgetConfig(
        page.dashboardId, parsed.data.queryConfigJson ?? parsed.data.queryConfig,
        parsed.data.type, parsed.data.visualConfigJson ?? parsed.data.visualConfig
      );

      const widget = await prisma.dashboardWidget.create({
        data: {
          pageId,
          title: parsed.data.title.trim(),
          subtitle: parsed.data.subtitle || null,
          type: parsed.data.type,
          layoutJson: parsed.data.layoutJson
            ? parsed.data.layoutJson
            : JSON.stringify(parsed.data.layout || defaultLayout),
          queryConfigJson: safeQueryConfigText,
          visualConfigJson: parsed.data.visualConfigJson
            ? parsed.data.visualConfigJson
            : JSON.stringify(parsed.data.visualConfig || {})
        }
      });

      return res.status(201).json(widget);
    } catch (error) {
      if (error instanceof RestrictedSqlError) return res.status(422).json({ code: error.code, error: error.message });
      if (error instanceof WidgetConfigurationError) return res.status(400).json({ error: error.message });
      console.error('Create widget error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// PUT /api/pages/widgets/:widgetId - Update a widget (SUPER_ADMIN only)
router.put(
  '/widgets/:widgetId',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { widgetId } = req.params;
    const { title, subtitle, type, layout, layoutJson, queryConfig, queryConfigJson, visualConfig, visualConfigJson } =
      req.body;

    try {
      const existing = await prisma.dashboardWidget.findUnique({
        where: { id: widgetId },
        include: { page: { select: { dashboardId: true } } }
      });
      if (!existing) {
        return res.status(404).json({ error: 'Widget not found' });
      }

      if (type !== undefined && !WIDGET_TYPES.includes(type)) {
        return res.status(400).json({ error: 'Invalid widget type' });
      }

      const configChanged = queryConfigJson !== undefined || queryConfig !== undefined;
      const visualChanged = type !== undefined || visualConfigJson !== undefined || visualConfig !== undefined;
      const nextQueryConfigText = configChanged || visualChanged
        ? await validateWidgetConfig(
          existing.page.dashboardId, queryConfigJson ?? queryConfig ?? existing.queryConfigJson,
          type ?? existing.type, visualConfigJson ?? visualConfig ?? existing.visualConfigJson
        )
        : existing.queryConfigJson;

      const updated = await prisma.dashboardWidget.update({
        where: { id: widgetId },
        data: {
          title: title !== undefined ? String(title).trim() : existing.title,
          subtitle: subtitle !== undefined ? subtitle : existing.subtitle,
          type: type !== undefined ? type : existing.type,
          layoutJson:
            layoutJson !== undefined
              ? toJsonText(layoutJson, '{}')
              : layout !== undefined
                ? JSON.stringify(layout)
                : existing.layoutJson,
          queryConfigJson: nextQueryConfigText,
          visualConfigJson:
            visualConfigJson !== undefined
              ? toJsonText(visualConfigJson, '{}')
              : visualConfig !== undefined
                ? JSON.stringify(visualConfig)
                : existing.visualConfigJson
        }
      });

      return res.json(updated);
    } catch (error) {
      if (error instanceof RestrictedSqlError) return res.status(422).json({ code: error.code, error: error.message });
      if (error instanceof WidgetConfigurationError) return res.status(400).json({ error: error.message });
      console.error('Update widget error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// DELETE /api/pages/widgets/:widgetId - Delete a widget (SUPER_ADMIN only)
router.delete(
  '/widgets/:widgetId',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { widgetId } = req.params;

    try {
      const existing = await prisma.dashboardWidget.findUnique({ where: { id: widgetId } });
      if (!existing) {
        return res.status(404).json({ error: 'Widget not found' });
      }

      await prisma.dashboardWidget.delete({ where: { id: widgetId } });
      return res.json({ success: true });
    } catch (error) {
      console.error('Delete widget error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// PUT /api/pages/:pageId/reorder-widgets - Batch update widget layouts (SUPER_ADMIN only)
router.put(
  '/:pageId/reorder-widgets',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { pageId } = req.params;
    const schema = z.object({
      layouts: z.array(
        z.object({
          id: z.string().min(1),
          layout: z.object({
            colSpan: z.number().int().min(1).max(12),
            height: z.enum(['sm', 'md', 'lg']).optional(),
            order: z.number().int().min(0)
          })
        })
      )
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid layouts payload' });
    }

    try {
      await prisma.$transaction(
        parsed.data.layouts.map(item =>
          prisma.dashboardWidget.updateMany({
            where: { id: item.id, pageId },
            data: { layoutJson: JSON.stringify(item.layout) }
          })
        )
      );

      return res.json({ success: true });
    } catch (error) {
      console.error('Reorder widgets error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// PUT /api/pages/dashboard/:dashboardId/reorder - Reorder pages on a dashboard (SUPER_ADMIN only)
router.put(
  '/dashboard/:dashboardId/reorder',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { dashboardId } = req.params;
    const parsed = z.object({ pageIds: z.array(z.string().min(1)).min(1) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Supply ordered pageIds array.' });
    }

    try {
      await prisma.$transaction(
        parsed.data.pageIds.map((pageId, index) =>
          prisma.dashboardPage.updateMany({
            where: { id: pageId, dashboardId },
            data: { sortOrder: index }
          })
        )
      );
      return res.json({ success: true });
    } catch (error) {
      console.error('Reorder pages error:', error);
      return res.status(500).json({ error: 'Failed to reorder pages' });
    }
  }
);

// POST /api/pages/:pageId/duplicate - Duplicate a page and all its widgets (SUPER_ADMIN only)
router.post(
  '/:pageId/duplicate',
  requireGlobalRole([GlobalRole.SUPER_ADMIN]),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { pageId } = req.params;
    const parsed = z.object({ name: z.string().trim().min(1).max(80).optional() }).safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid page name.' });
    }

    try {
      const existing = await prisma.dashboardPage.findUnique({
        where: { id: pageId },
        include: { widgets: { orderBy: { createdAt: 'asc' } } }
      });
      if (!existing) {
        return res.status(404).json({ error: 'Dashboard page not found' });
      }

      const maxOrder = await prisma.dashboardPage.count({ where: { dashboardId: existing.dashboardId } });
      const duplicated = await prisma.dashboardPage.create({
        data: {
          dashboardId: existing.dashboardId,
          name: parsed.data.name || `${existing.name} (Copy)`,
          sortOrder: maxOrder,
          isPublished: existing.isPublished,
          slicersJson: existing.slicersJson,
          widgets: {
            create: existing.widgets.map(w => ({
              title: w.title,
              subtitle: w.subtitle,
              type: w.type,
              layoutJson: w.layoutJson,
              queryConfigJson: w.queryConfigJson,
              visualConfigJson: w.visualConfigJson
            }))
          }
        },
        include: { widgets: true }
      });

      await createAuditLog(
        req.user!.id,
        'DUPLICATE_DASHBOARD_PAGE',
        `Duplicated page '${existing.name}' -> '${duplicated.name}'`,
        req.ip
      );

      return res.status(201).json(duplicated);
    } catch (error) {
      console.error('Duplicate page error:', error);
      return res.status(500).json({ error: 'Failed to duplicate page' });
    }
  }
);

const savedViewStateSchema = z.object({
  dateRange: z.object({
    preset: z.enum(['all', '7d', '30d', '90d', 'ytd', 'fy', 'custom']),
    from: z.string().optional(),
    to: z.string().optional()
  }),
  roleDateRanges: z.record(z.string(), z.object({ from: z.string(), to: z.string() })).default({}),
  dropdownSelections: z.record(z.string(), z.array(z.string())).default({})
}).strict();

// GET /api/pages/views/:dashboardId/:pageId - Load personal + shared saved filter views
router.get(
  '/views/:dashboardId/:pageId',
  requireDashboardAccess('read'),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const { dashboardId, pageId } = req.params;
    try {
      const views = await prisma.dashboardSavedView.findMany({
        where: {
          dashboardId,
          pageId,
          OR: [{ createdById: req.user!.id }, { isShared: true }]
        },
        orderBy: [{ isShared: 'desc' }, { updatedAt: 'desc' }]
      });
      return res.json(views);
    } catch (error) {
      console.error('Fetch saved views error:', error);
      return res.status(500).json({ error: 'Failed to load saved views' });
    }
  }
);

// POST /api/pages/views - Save or update a personal or shared filter view
router.post(
  '/views',
  requireDashboardAccess('read'),
  async (req: AuthenticatedRequest, res: Response): Promise<any> => {
    const schema = z.object({
      dashboardId: z.string().min(1),
      pageId: z.string().min(1),
      name: z.string().trim().min(1).max(80),
      state: savedViewStateSchema,
      isShared: z.boolean().optional()
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide a valid saved view name and filter state.' });
    }
    const { dashboardId, pageId, name, state, isShared } = parsed.data;
    const shareView = Boolean(isShared && req.user!.globalRole === GlobalRole.SUPER_ADMIN);
    try {
      const page = await prisma.dashboardPage.findFirst({ where: { id: pageId, dashboardId } });
      if (!page) return res.status(404).json({ error: 'Dashboard page not found' });

      const saved = await prisma.dashboardSavedView.upsert({
        where: {
          dashboardId_pageId_createdById_name: {
            dashboardId,
            pageId,
            createdById: req.user!.id,
            name
          }
        },
        update: {
          stateJson: state,
          isShared: shareView
        },
        create: {
          dashboardId,
          pageId,
          name,
          stateJson: state,
          isShared: shareView,
          createdById: req.user!.id
        }
      });
      return res.status(201).json(saved);
    } catch (error) {
      console.error('Save filter view error:', error);
      return res.status(500).json({ error: 'Failed to save filter view' });
    }
  }
);

// DELETE /api/pages/views/:viewId - Delete a saved filter view (owner or SUPER_ADMIN)
router.delete('/views/:viewId', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const view = await prisma.dashboardSavedView.findUnique({ where: { id: req.params.viewId } });
    if (!view) return res.status(404).json({ error: 'Saved view not found' });
    if (view.createdById !== req.user!.id && req.user!.globalRole !== GlobalRole.SUPER_ADMIN) {
      return res.status(403).json({ error: 'You can only delete your own saved views.' });
    }
    await prisma.dashboardSavedView.delete({ where: { id: view.id } });
    return res.json({ success: true });
  } catch (error) {
    console.error('Delete saved view error:', error);
    return res.status(500).json({ error: 'Failed to delete saved view' });
  }
});

export default router;
