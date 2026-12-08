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

function validateWidgetCustomSqlIfPresent(queryConfigText: string): string {
  try {
    const parsed = JSON.parse(queryConfigText) as { customSql?: unknown };
    if (typeof parsed?.customSql === 'string' && parsed.customSql.trim()) {
      parsed.customSql = assertSafeReadOnlySelectSql(parsed.customSql);
      return JSON.stringify(parsed);
    }
  } catch (err: any) {
    if (err instanceof SyntaxError) return queryConfigText;
    throw err;
  }
  return queryConfigText;
}

const router = Router();

router.use(authenticateToken);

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
      const pages = await prisma.dashboardPage.findMany({
        where: { dashboardId },
        include: {
          widgets: {
            orderBy: { createdAt: 'asc' }
          }
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]
      });

      return res.json(pages);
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

      const rawQueryConfigText = parsed.data.queryConfigJson
        ? parsed.data.queryConfigJson
        : JSON.stringify(parsed.data.queryConfig || {});
      const safeQueryConfigText = validateWidgetCustomSqlIfPresent(rawQueryConfigText);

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
      const existing = await prisma.dashboardWidget.findUnique({ where: { id: widgetId } });
      if (!existing) {
        return res.status(404).json({ error: 'Widget not found' });
      }

      if (type !== undefined && !WIDGET_TYPES.includes(type)) {
        return res.status(400).json({ error: 'Invalid widget type' });
      }

      const nextQueryConfigText =
        queryConfigJson !== undefined
          ? validateWidgetCustomSqlIfPresent(toJsonText(queryConfigJson, '{}'))
          : queryConfig !== undefined
            ? validateWidgetCustomSqlIfPresent(JSON.stringify(queryConfig))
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

export default router;
