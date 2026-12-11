import { Router, Response } from 'express';
import prisma from '../lib/prisma.js';
import { authenticateToken, readDashboardPermissions, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { createAuditLog } from '../services/audit.js';
import { GlobalRole } from '@prisma/client';
import { discoverDataSourceRelations } from '../services/relationDiscovery.js';

const router = Router();

router.use(authenticateToken);

async function resolveDataSourceId(idOrDashboardId: string): Promise<{ dataSourceId: string | null; dashboardId: string | null }> {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: idOrDashboardId },
    select: { id: true, dataSourceId: true }
  });
  if (dashboard) {
    return { dataSourceId: dashboard.dataSourceId, dashboardId: dashboard.id };
  }

  const ds = await prisma.dataSource.findUnique({
    where: { id: idOrDashboardId },
    select: { id: true }
  });
  if (ds) {
    return { dataSourceId: ds.id, dashboardId: null };
  }

  return { dataSourceId: null, dashboardId: null };
}

// GET /api/relations/:dashboardId/suggestions - 3-signal data-driven relation suggestions (SUPER_ADMIN only)
router.get('/:dashboardId/suggestions', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId } = req.params;

  try {
    const resolved = await resolveDataSourceId(dashboardId);
    if (!resolved.dataSourceId) {
      return res.json([]);
    }

    const { suggestions } = await discoverDataSourceRelations(resolved.dataSourceId);
    return res.json(suggestions);
  } catch (error) {
    console.error('Suggest relations error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/relations/:dashboardId/bulk - Bulk create manual/confirmed relations (SUPER_ADMIN only)
router.post('/:dashboardId/bulk', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId } = req.params;
  const { relations } = req.body; // Array<{ fromTable, fromColumn, toTable, toColumn, confidence? }>

  if (!relations || !Array.isArray(relations) || relations.length === 0) {
    return res.status(400).json({ error: 'relations array is required and cannot be empty' });
  }

  try {
    const resolved = await resolveDataSourceId(dashboardId);
    if (!resolved.dataSourceId) {
      return res.status(404).json({ error: 'Data source not found for this dashboard' });
    }

    const dataSourceId = resolved.dataSourceId;
    const created: any[] = [];
    const skipped: any[] = [];

    for (const rel of relations) {
      const { fromTable, fromColumn, toTable, toColumn, confidence } = rel;
      if (!fromTable || !fromColumn || !toTable || !toColumn) {
        skipped.push({ ...rel, reason: 'Missing fields' });
        continue;
      }

      const existing = await prisma.tableRelation.findUnique({
        where: {
          dataSourceId_fromTable_fromColumn_toTable_toColumn: {
            dataSourceId,
            fromTable,
            fromColumn,
            toTable,
            toColumn
          }
        }
      });

      if (existing) {
        skipped.push({ ...rel, reason: 'Relationship already exists' });
        continue;
      }

      const newRel = await prisma.tableRelation.create({
        data: {
          dataSourceId,
          fromTable,
          fromColumn,
          toTable,
          toColumn,
          isManual: true,
          confidence: confidence || 'manual'
        }
      });
      created.push(newRel);
    }

    if (created.length > 0) {
      await createAuditLog(
        req.user!.id,
        'CREATE_RELATIONS_BULK',
        `Super admin bulk created ${created.length} relations`,
        req.ip
      );
    }

    return res.status(201).json({
      success: true,
      createdCount: created.length,
      created,
      skipped
    });
  } catch (error) {
    console.error('Bulk create relations error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Get all relations for a dashboard or data source
router.get('/:dashboardId', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId } = req.params;
  const isSuper = req.user!.globalRole === GlobalRole.SUPER_ADMIN;

  try {
    const resolved = await resolveDataSourceId(dashboardId);

    if (!isSuper) {
      if (!resolved.dashboardId) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const assignment = await prisma.dashboardAssignment.findUnique({
        where: {
          userId_dashboardId: {
            userId: req.user!.id,
            dashboardId: resolved.dashboardId
          }
        }
      });
      if (!assignment || !readDashboardPermissions(assignment.permissionsJson)?.detail) {
        return res.status(403).json({ error: 'Forbidden: You do not have access to this dashboard' });
      }
    }

    if (!resolved.dataSourceId) {
      return res.json([]);
    }

    const relations = await prisma.tableRelation.findMany({
      where: { dataSourceId: resolved.dataSourceId },
      orderBy: { createdAt: 'desc' }
    });
    if (isSuper) return res.json(relations);
    const visible = await prisma.schemaField.findMany({
      where: { isVisible: true, schemaModel: { dataSourceId: resolved.dataSourceId, isVisible: true } },
      select: { name: true, schemaModel: { select: { name: true } } }
    });
    const allowed = new Set(visible.map(field => `${field.schemaModel.name}.${field.name}`));
    return res.json(relations.filter(relation => allowed.has(`${relation.fromTable}.${relation.fromColumn}`) &&
      allowed.has(`${relation.toTable}.${relation.toColumn}`)));
  } catch (error) {
    console.error('Fetch relations error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Create a manual relation (SUPER_ADMIN only)
router.post('/:dashboardId', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId } = req.params;
  const { fromTable, fromColumn, toTable, toColumn } = req.body;

  if (!fromTable || !fromColumn || !toTable || !toColumn) {
    return res.status(400).json({ error: 'fromTable, fromColumn, toTable, and toColumn are required' });
  }

  try {
    const resolved = await resolveDataSourceId(dashboardId);
    if (!resolved.dataSourceId) {
      return res.status(404).json({ error: 'Data source not found for this dashboard' });
    }

    const dataSourceId = resolved.dataSourceId;

    const existing = await prisma.tableRelation.findUnique({
      where: {
        dataSourceId_fromTable_fromColumn_toTable_toColumn: {
          dataSourceId,
          fromTable,
          fromColumn,
          toTable,
          toColumn
        }
      }
    });

    if (existing) {
      return res.status(400).json({ error: 'This relationship already exists' });
    }

    const relation = await prisma.tableRelation.create({
      data: {
        dataSourceId,
        fromTable,
        fromColumn,
        toTable,
        toColumn,
        isManual: true,
        confidence: 'manual'
      }
    });

    await createAuditLog(
      req.user!.id,
      'CREATE_RELATION',
      `Super admin created manual relation: ${fromTable}.${fromColumn} -> ${toTable}.${toColumn}`,
      req.ip
    );

    return res.status(201).json(relation);
  } catch (error) {
    console.error('Create relation error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete a relation (SUPER_ADMIN only)
router.delete('/:dashboardId/:relationId', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId, relationId } = req.params;

  try {
    const resolved = await resolveDataSourceId(dashboardId);
    if (!resolved.dataSourceId) {
      return res.status(404).json({ error: 'Data source not found' });
    }

    const relation = await prisma.tableRelation.findFirst({
      where: { id: relationId, dataSourceId: resolved.dataSourceId }
    });

    if (!relation) {
      return res.status(404).json({ error: 'Relationship not found' });
    }

    if (!relation.isManual) {
      return res.status(400).json({ error: 'Cannot delete database-introspected foreign key relationships' });
    }

    await prisma.tableRelation.delete({
      where: { id: relationId }
    });

    await createAuditLog(
      req.user!.id,
      'DELETE_RELATION',
      `Super admin deleted manual relation: ${relation.fromTable}.${relation.fromColumn} -> ${relation.toTable}.${relation.toColumn}`,
      req.ip
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('Delete relation error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
