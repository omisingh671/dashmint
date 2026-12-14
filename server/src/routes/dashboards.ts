import { Router, Response } from 'express';
import prisma from '../lib/prisma.js';
import { authenticateToken, readDashboardPermissions, requireDashboardAccess, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { createAuditLog } from '../services/audit.js';
import { GlobalRole } from '@prisma/client';
import { z } from 'zod';
import {
  detectDataSourceSchemaDrift,
  introspectMySQLConnection,
  parsePrismaSchemaText,
  PrismaSchemaImportError,
  syncDataSourceSchema,
  syncMySQLRelations,
  testMySQLConnection
} from '../services/introspect.js';
import { parseDataSourceRuleset } from '../services/dataSourceRuleset.js';
import { autoLinkHighConfidenceRelations } from '../services/relationDiscovery.js';
import { generateAutoDashboard, generateReviewedKpi, listDashboardRevisions, restoreDashboardRevision } from '../services/autoDashboard.js';
import { dbPoolManager } from '../services/query.js';
import { encrypt } from '../lib/crypto.js';
import { checkSourceReplacement, SourceCompatibilityError } from '../services/sourceCompatibility.js';

const router = Router();

router.use(authenticateToken);

// List dashboards (Super Admin sees all, Admin sees assigned only)
router.get('/', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const isSuper = req.user!.globalRole === GlobalRole.SUPER_ADMIN;

    if (isSuper) {
      const dashboards = await prisma.dashboard.findMany({
        include: {
          dataSource: {
            select: {
              id: true,
              name: true,
              host: true,
              port: true,
              database: true,
              domainHint: true,
              lastSyncedAt: true,
              rulesetJson: true
            }
          },
          pages: {
            select: { isPublished: true }
          },
          _count: {
            select: {
              assignments: true,
              reports: true
            }
          }
        },
        orderBy: { createdAt: 'desc' }
      });

      const formatted = dashboards.map(({ pages, _count, dataSource, ...d }) => {
        const parsedRuleset = parseDataSourceRuleset(dataSource?.rulesetJson);
        const rulesetRuleCount =
          parsedRuleset.activeFilters.length +
          parsedRuleset.canonicalColumns.length +
          parsedRuleset.hiddenColumns.length +
          parsedRuleset.requiredGroupBy.length +
          parsedRuleset.enumMappings.length +
          (parsedRuleset.existsRules?.length || 0);
        const safeDataSource = dataSource
          ? {
              id: dataSource.id,
              name: dataSource.name,
              host: dataSource.host,
              port: dataSource.port,
              database: dataSource.database,
              domainHint: dataSource.domainHint,
              lastSyncedAt: dataSource.lastSyncedAt
            }
          : null;
        return {
          ...d,
          dataSource: safeDataSource,
          publishedPageCount: pages.filter(p => p.isPublished).length,
          draftPageCount: pages.filter(p => !p.isPublished).length,
          assignmentCount: _count.assignments,
          reportCount: _count.reports,
          rulesetRuleCount,
          connection: safeDataSource
            ? {
                host: safeDataSource.host,
                port: safeDataSource.port,
                database: safeDataSource.database
              }
            : null
        };
      });

      return res.json(formatted);
    } else {
      const dashboards = await prisma.dashboard.findMany({
        where: {
          assignments: {
            some: { userId: req.user!.id }
          }
        },
        include: {
          assignments: { where: { userId: req.user!.id }, select: { permissionsJson: true } },
          dataSource: {
            select: {
              id: true,
              name: true,
              database: true,
              domainHint: true
            }
          }
        },
        orderBy: { createdAt: 'desc' }
      });
      return res.json(dashboards.flatMap(({ assignments, ...dashboard }) => {
        const permission = assignments[0] && readDashboardPermissions(assignments[0].permissionsJson);
        return permission?.read ? [dashboard] : [];
      }));
    }
  } catch (error) {
    console.error('Fetch dashboards error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Create a dashboard (SUPER_ADMIN only) - optionally attached to an existing DataSource
router.post('/', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { name, description, dataSourceId } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Dashboard name is required' });
  }

  try {
    if (dataSourceId) {
      const ds = await prisma.dataSource.findUnique({ where: { id: dataSourceId } });
      if (!ds) {
        return res.status(404).json({ error: 'Selected data source not found' });
      }
    }

    const dashboard = await prisma.dashboard.create({
      data: {
        name,
        description,
        dataSourceId: dataSourceId || null
      },
      include: {
        dataSource: {
          select: {
            id: true,
            name: true,
            host: true,
            port: true,
            database: true,
            domainHint: true
          }
        }
      }
    });

    await createAuditLog(
      req.user!.id,
      'CREATE_DASHBOARD',
      `Super admin created dashboard: ${name} (${dashboard.id})`,
      req.ip
    );

    return res.status(201).json(dashboard);
  } catch (error) {
    console.error('Create dashboard error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Get dashboard details (including linked dataSource & schema model visibility configuration)
router.get('/:dashboardId', requireDashboardAccess('read'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId: id } = req.params;

  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id },
      include: {
        dataSource: {
          select: {
            id: true,
            name: true,
            description: true,
            host: true,
            port: true,
            username: true,
            database: true,
            sslEnabled: true,
            domainHint: true,
            currencySymbol: true,
            aiExternalConsent: true,
            lastSyncedAt: true,
            rulesetJson: true,
            dashboards: {
              select: {
                id: true,
                name: true
              }
            },
            models: {
              include: {
                fields: true
              },
              orderBy: { name: 'asc' }
            },
            relations: true
          }
        },
        assignments: {
          where: {
            userId: req.user!.id
          }
        }
      }
    });

    if (!dashboard) {
      return res.status(404).json({ error: 'Dashboard not found' });
    }

    const isSuper = req.user!.globalRole === GlobalRole.SUPER_ADMIN;
    if (!isSuper) {
      const source = dashboard.dataSource;
      const assignment = dashboard.assignments[0];
      const permissions = assignment && readDashboardPermissions(assignment.permissionsJson);
      if (!permissions?.read) return res.status(403).json({ error: 'Forbidden: You do not have access to this dashboard' });
      const models = permissions.detail ? (source?.models ?? []).filter(model => model.isVisible).map(model => ({
        ...model, fields: model.fields.filter(field => field.isVisible)
      })) : [];
      return res.json({
        ...dashboard,
        dataSource: source ? { id: source.id, name: source.name, database: source.database, currencySymbol: source.currencySymbol, models, relations: [] } : null,
        canManageDashboard: false,
        canReadDetail: permissions.detail,
        connection: null,
        models
      });
    }

    // Provide backward-compatible connection & models properties alongside dataSource
    const rawRulesetJson = dashboard.dataSource?.rulesetJson;
    const parsedRuleset = parseDataSourceRuleset(rawRulesetJson);
    const rulesetRuleCount =
      parsedRuleset.activeFilters.length +
      parsedRuleset.canonicalColumns.length +
      parsedRuleset.hiddenColumns.length +
      parsedRuleset.requiredGroupBy.length +
      parsedRuleset.enumMappings.length +
      (parsedRuleset.existsRules?.length || 0);
    const safeDataSource = dashboard.dataSource
      ? {
          id: dashboard.dataSource.id,
          name: dashboard.dataSource.name,
          description: dashboard.dataSource.description,
          host: dashboard.dataSource.host,
          port: dashboard.dataSource.port,
          username: dashboard.dataSource.username,
          database: dashboard.dataSource.database,
          sslEnabled: dashboard.dataSource.sslEnabled,
          domainHint: dashboard.dataSource.domainHint,
          currencySymbol: dashboard.dataSource.currencySymbol,
          aiExternalConsent: dashboard.dataSource.aiExternalConsent,
          lastSyncedAt: dashboard.dataSource.lastSyncedAt,
          dashboards: dashboard.dataSource.dashboards,
          models: dashboard.dataSource.models,
          relations: dashboard.dataSource.relations
        }
      : null;

    return res.json({
      ...dashboard,
      dataSource: safeDataSource,
      rulesetRuleCount,
      canManageDashboard: req.user!.globalRole === GlobalRole.SUPER_ADMIN,
      connection: safeDataSource
        ? {
            host: safeDataSource.host,
            port: safeDataSource.port,
            username: safeDataSource.username,
            database: safeDataSource.database,
            sslEnabled: safeDataSource.sslEnabled
          }
        : null,
      models: safeDataSource?.models || []
    });
  } catch (error) {
    console.error('Fetch dashboard details error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Update dashboard info or switch linked DataSource (SUPER_ADMIN only)
router.put('/:id', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { name, description, dataSourceId } = req.body;

  try {
    const existing = await prisma.dashboard.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Dashboard not found' });
    }

    if (dataSourceId) {
      const ds = await prisma.dataSource.findUnique({ where: { id: dataSourceId } });
      if (!ds) {
        return res.status(404).json({ error: 'Selected data source not found' });
      }
    }

    const updated = await prisma.$transaction(async tx => {
      if (dataSourceId && dataSourceId !== existing.dataSourceId) {
        await checkSourceReplacement(tx, id, dataSourceId);
      }
      return tx.dashboard.update({
        where: { id },
        data: { name, description, dataSourceId }
      });
    }, { timeout: 60000 });

    await createAuditLog(
      req.user!.id,
      'UPDATE_DASHBOARD',
      `Super admin updated dashboard details for: ${updated.name} (${id})`,
      req.ip
    );

    return res.json(updated);
  } catch (error) {
    if (error instanceof SourceCompatibilityError) {
      return res.status(409).json({ error: error.message, affected: error.affected });
    }
    console.error('Update dashboard error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete dashboard (SUPER_ADMIN only)
router.delete('/:id', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const dashboard = await prisma.dashboard.findUnique({ where: { id } });
    if (!dashboard) {
      return res.status(404).json({ error: 'Dashboard not found' });
    }

    await prisma.dashboard.delete({ where: { id } });

    await createAuditLog(
      req.user!.id,
      'DELETE_DASHBOARD',
      `Super admin deleted dashboard: ${dashboard.name} (${id})`,
      req.ip
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('Delete dashboard error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/dashboards/:id/ai-consent - Update external AI schema-sharing consent (SUPER_ADMIN only)
router.put('/:id/ai-consent', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = z.object({ aiExternalConsent: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'aiExternalConsent boolean is required' });
  }
  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id: req.params.id },
      select: { id: true, name: true, dataSourceId: true }
    });
    if (!dashboard?.dataSourceId) {
      return res.status(404).json({ error: 'Connect a data source before updating AI consent.' });
    }
    const updated = await prisma.dataSource.update({
      where: { id: dashboard.dataSourceId },
      data: { aiExternalConsent: parsed.data.aiExternalConsent },
      select: { id: true, aiExternalConsent: true }
    });
    await createAuditLog(
      req.user!.id,
      'UPDATE_AI_CONSENT',
      `Super admin set external AI schema sharing to ${updated.aiExternalConsent} for dashboard '${dashboard.name}'`,
      req.ip
    );
    return res.json(updated);
  } catch (error) {
    console.error('Update AI consent error:', error);
    return res.status(500).json({ error: 'Failed to update AI consent' });
  }
});

// Save database connection details via dashboard (creates or updates linked DataSource)
router.post('/:id/connection', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { host, port, username, password, database, sslEnabled, domainHint } = req.body;

  if (!host || !port || !username || !database) {
    return res.status(400).json({ error: 'Host, port, username, and database name are required' });
  }

  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id },
      include: { dataSource: true }
    });
    if (!dashboard) {
      return res.status(404).json({ error: 'Dashboard not found' });
    }

    const portNum = parseInt(port, 10);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return res.status(400).json({ error: 'Valid port number (1-65535) is required' });
    }

    const hasNewPassword = password !== undefined && password !== '';
    if (!hasNewPassword && !dashboard.dataSource) {
      return res.status(400).json({ error: 'Password is required for a new database connection' });
    }

    try {
      await testMySQLConnection(
        {
          host,
          port: portNum,
          username,
          password: hasNewPassword ? password : dashboard.dataSource!.password,
          database,
          sslEnabled: !!sslEnabled
        },
        !hasNewPassword
      );
    } catch (connErr: any) {
      return res.status(400).json({
        error: `Connection check failed — existing settings were kept. ${connErr?.message || 'Unable to connect to MySQL.'}`
      });
    }

    let dataSource;
    if (dashboard.dataSourceId && dashboard.dataSource) {
      if (database !== dashboard.dataSource.database) {
        const candidateModels = await introspectMySQLConnection(
          {
            host,
            port: portNum,
            username,
            password: hasNewPassword ? password : dashboard.dataSource.password,
            database,
            sslEnabled: !!sslEnabled
          },
          !hasNewPassword
        );
        await syncDataSourceSchema(dashboard.dataSourceId, candidateModels);
      }

      await dbPoolManager.closePool(dashboard.dataSourceId);
      dataSource = await prisma.dataSource.update({
        where: { id: dashboard.dataSourceId },
        data: {
          host,
          port: portNum,
          username,
          password: hasNewPassword ? encrypt(password) : undefined,
          database,
          sslEnabled: !!sslEnabled,
          ...(domainHint ? { domainHint } : {})
        }
      });
    } else {
      dataSource = await prisma.dataSource.create({
        data: {
          name: `${dashboard.name} (${database})`,
          description: dashboard.description || `Connection for ${database}`,
          host,
          port: portNum,
          username,
          password: encrypt(password),
          database,
          sslEnabled: !!sslEnabled,
          domainHint: domainHint || 'auto'
        }
      });

      await prisma.dashboard.update({
        where: { id },
        data: { dataSourceId: dataSource.id }
      });
    }

    await createAuditLog(
      req.user!.id,
      'SAVE_CONNECTION',
      `Super admin saved database connection for dashboard ${dashboard.name} (${id})`,
      req.ip
    );

    const { password: _, ...rest } = dataSource;
    return res.json(rest);
  } catch (error) {
    if (error instanceof SourceCompatibilityError) {
      return res.status(409).json({ error: error.message, affected: error.affected });
    }
    console.error('Save connection details error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Trigger database schema introspection for dashboard's DataSource
router.post('/:id/introspect', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id },
      include: { dataSource: true }
    });

    if (!dashboard) {
      return res.status(404).json({ error: 'Dashboard not found' });
    }

    if (!dashboard.dataSource) {
      return res.status(400).json({ error: 'No data source connected to this dashboard' });
    }

    const parsedModels = await introspectMySQLConnection(dashboard.dataSource);
    const syncResult = await syncDataSourceSchema(dashboard.dataSource.id, parsedModels, { verifyLiveSql: true });
    await syncMySQLRelations(dashboard.dataSource.id, dashboard.dataSource);
    const discovery = await autoLinkHighConfidenceRelations(dashboard.dataSource.id);

    await createAuditLog(
      req.user!.id,
      'INTROSPECT_DATABASE',
      `Super admin triggered database introspection for dashboard: ${dashboard.name} (${id})`,
      req.ip
    );

    return res.json({
      success: true,
      models: parsedModels,
      hiddenSensitiveFields: syncResult.hiddenSensitiveFields,
      autoLinkedCount: discovery.autoLinkedCount,
      reviewNeeded: discovery.reviewNeeded
    });
  } catch (error: any) {
    if (error instanceof SourceCompatibilityError) {
      return res.status(409).json({ error: error.message, affected: error.affected });
    }
    console.error('Database introspection error:', error);
    return res.status(500).json({ error: `Introspection failed: ${error.message || error}` });
  }
});

// Upload Prisma schema text for dashboard's DataSource
router.post('/:id/upload-schema', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { schemaText } = req.body;

  if (!schemaText) {
    return res.status(400).json({ error: 'schemaText is required' });
  }

  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id },
      include: { dataSource: true }
    });
    if (!dashboard) {
      return res.status(404).json({ error: 'Dashboard not found' });
    }

    const parsedModels = parsePrismaSchemaText(schemaText);
    let targetDsId = dashboard.dataSourceId;
    if (!targetDsId) {
      const ds = await prisma.dataSource.create({
        data: {
          name: `${dashboard.name} (Schema)`,
          host: 'localhost',
          port: 3306,
          username: 'schema_only',
          password: '',
          database: dashboard.name.toLowerCase().replace(/[^a-z0-9_]/g, '_') || 'schema_db'
        }
      });
      targetDsId = ds.id;
      await prisma.dashboard.update({
        where: { id },
        data: { dataSourceId: targetDsId }
      });
    }

    const syncResult = await syncDataSourceSchema(targetDsId, parsedModels);
    const discovery = await autoLinkHighConfidenceRelations(targetDsId);

    await createAuditLog(
      req.user!.id,
      'UPLOAD_PRISMA_SCHEMA',
      `Super admin uploaded Prisma schema for dashboard: ${dashboard.name} (${id})`,
      req.ip
    );

    return res.json({
      success: true,
      models: parsedModels,
      hiddenSensitiveFields: syncResult.hiddenSensitiveFields,
      autoLinkedCount: discovery.autoLinkedCount,
      reviewNeeded: discovery.reviewNeeded
    });
  } catch (error: any) {
    if (error instanceof PrismaSchemaImportError) return res.status(400).json({ error: error.message });
    if (error instanceof SourceCompatibilityError) {
      return res.status(409).json({ error: error.message, affected: error.affected });
    }
    console.error('Prisma schema upload parsing error:', error);
    return res.status(500).json({ error: `Schema parsing failed: ${error.message || error}` });
  }
});

// Update schema visibility / display configurations for dashboard's DataSource
router.put('/:id/schema-config', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { config } = req.body;

  if (!config || !Array.isArray(config.models)) {
    return res.status(400).json({ error: 'Invalid configuration format' });
  }

  try {
    const dashboard = await prisma.dashboard.findUnique({ where: { id } });
    if (!dashboard || !dashboard.dataSourceId) {
      return res.status(404).json({ error: 'Dashboard or linked data source not found' });
    }

    const dataSourceId = dashboard.dataSourceId;

    await prisma.$transaction(async (tx) => {
      for (const modelCfg of config.models) {
        await tx.schemaModel.update({
          where: { id: modelCfg.id, dataSourceId },
          data: {
            isVisible: modelCfg.isVisible,
            displayName: modelCfg.displayName
          }
        });

        if (Array.isArray(modelCfg.fields)) {
          for (const fieldCfg of modelCfg.fields) {
            await tx.schemaField.update({
              where: { id: fieldCfg.id, schemaModelId: modelCfg.id },
              data: {
                isVisible: fieldCfg.isVisible,
                displayName: fieldCfg.displayName,
                ...(fieldCfg.semanticRole ? { semanticRole: fieldCfg.semanticRole } : {}),
                ...(fieldCfg.displayFormat ? { displayFormat: fieldCfg.displayFormat } : {})
              }
            });
          }
        }
      }
    });

    await createAuditLog(
      req.user!.id,
      'UPDATE_SCHEMA_CONFIG',
      `Super admin updated schema visibility config for dashboard: ${dashboard.name} (${id})`,
      req.ip
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('Save schema config error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/dashboards/:id/auto-generate - Auto-generate multi-page Power BI dashboard (SUPER_ADMIN only)
const reviewedKpiRequest = z.object({
  reviewedMeasureRevisionId: z.string().uuid(),
  previewOnly: z.boolean().optional(),
  proposalId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  replaceExisting: z.literal(false).optional()
}).strict();

router.post('/:id/auto-generate', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { replaceExisting, previewOnly, proposalId, asDraft } = req.body || {};

  try {
    if (req.body?.reviewedMeasureRevisionId !== undefined) {
      const parsed = reviewedKpiRequest.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Choose a reviewed measure revision to add a KPI without replacing pages.' });
      const result = await generateReviewedKpi(id, req.user!.id, parsed.data);
      return res.status(parsed.data.previewOnly ? 200 : 201).json(result);
    }
    const result = await generateAutoDashboard(id, req.user!.id, {
      replaceExisting: !!replaceExisting,
      previewOnly: previewOnly === true,
      proposalId: typeof proposalId === 'string' ? proposalId : undefined,
      asDraft: asDraft === true
    });
    return res.status(previewOnly === true ? 200 : 201).json(result);
  } catch (error: any) {
    console.error('Auto-generate dashboard error:', error);
    return res.status(400).json({ error: error.message || 'Failed to auto-generate dashboard' });
  }
});

// GET /api/dashboards/:id/revisions - List saved canvas snapshots for recovery (SUPER_ADMIN only)
router.get('/:id/revisions', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const revisions = await listDashboardRevisions(req.params.id);
    return res.json(revisions);
  } catch (error: any) {
    console.error('List dashboard revisions error:', error);
    return res.status(500).json({ error: 'Failed to load dashboard revisions' });
  }
});

// POST /api/dashboards/:id/revisions/:revisionId/restore - Restore a saved canvas snapshot (SUPER_ADMIN only)
router.post('/:id/revisions/:revisionId/restore', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id, revisionId } = req.params;

  try {
    const result = await restoreDashboardRevision(id, revisionId, req.user!.id);
    return res.json(result);
  } catch (error: any) {
    console.error('Restore dashboard revision error:', error);
    const status = /not found/i.test(error?.message || '') ? 404 : 400;
    return res.status(status).json({ error: error.message || 'Failed to restore dashboard revision' });
  }
});

// GET /api/dashboards/:id/schema-drift - Check live MySQL schema vs cached models & widgets (SUPER_ADMIN only)
router.get('/:id/schema-drift', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id: req.params.id },
      select: { id: true, dataSourceId: true }
    });
    if (!dashboard) return res.status(404).json({ error: 'Dashboard not found' });
    if (!dashboard.dataSourceId) {
      return res.status(400).json({ error: 'Connect a database to check schema drift.' });
    }
    const report = await detectDataSourceSchemaDrift(dashboard.dataSourceId);
    return res.json(report);
  } catch (error: any) {
    console.error('Schema drift check error:', error);
    return res.status(400).json({ error: error.message || 'Failed to inspect live schema drift' });
  }
});

// POST /api/dashboards/:id/clone - Duplicate dashboard layout & pages (SUPER_ADMIN only)
router.post('/:id/clone', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(120).optional(),
    asDraft: z.boolean().optional().default(true)
  }).safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide a valid dashboard name.' });
  }

  try {
    const source = await prisma.dashboard.findUnique({
      where: { id: req.params.id },
      include: {
        pages: {
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          include: { widgets: { orderBy: { createdAt: 'asc' } } }
        }
      }
    });
    if (!source) return res.status(404).json({ error: 'Dashboard not found' });

    const cloneName = parsed.data.name || `${source.name} (Copy)`;
    const created = await prisma.$transaction(async (tx) => {
      const dash = await tx.dashboard.create({
        data: {
          name: cloneName,
          description: source.description,
          dataSourceId: source.dataSourceId
        }
      });

      for (const page of source.pages) {
        await tx.dashboardPage.create({
          data: {
            dashboardId: dash.id,
            name: page.name,
            sortOrder: page.sortOrder,
            isPublished: parsed.data.asDraft ? false : page.isPublished,
            slicersJson: page.slicersJson,
            widgets: {
              create: page.widgets.map(w => ({
                title: w.title,
                subtitle: w.subtitle,
                type: w.type,
                layoutJson: w.layoutJson,
                queryConfigJson: w.queryConfigJson,
                visualConfigJson: w.visualConfigJson
              }))
            }
          }
        });
      }

      return dash;
    });

    await createAuditLog(
      req.user!.id,
      'CLONE_DASHBOARD',
      `Super admin cloned dashboard '${source.name}' (${source.id}) to '${created.name}' (${created.id})`,
      req.ip
    );

    return res.status(201).json(created);
  } catch (error: any) {
    console.error('Clone dashboard error:', error);
    return res.status(500).json({ error: 'Failed to clone dashboard' });
  }
});

export default router;
