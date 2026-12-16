import { Router, Response } from 'express';
import { z } from 'zod';
import { GlobalRole, Prisma } from '@prisma/client';
import prisma from '../lib/prisma.js';
import { authenticateToken, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { createAuditLog } from '../services/audit.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { createReadOnlyCustomerConnection } from '../lib/customerMysql.js';
import { escapeId } from 'mysql2';
import {
  detectDataSourceSchemaDrift,
  testMySQLConnection,
  introspectMySQLConnection,
  parsePrismaSchemaText,
  PrismaSchemaImportError,
  readMySQLForeignKeys,
  saveDataSourceSchemaConfig,
  syncDataSourceSchema,
  syncMySQLRelations,
  writeDataSourceSchema
} from '../services/introspect.js';
import { parseDataSourceRuleset } from '../services/dataSourceRuleset.js';
import {
  discoverDataSourceRelations,
  autoLinkHighConfidenceRelations
} from '../services/relationDiscovery.js';
import { dbPoolManager } from '../services/query.js';
import { authorizedQueryCache } from '../services/queryCache.js';
import { SourceCompatibilityError } from '../services/sourceCompatibility.js';
import { verifyCustomSqlSource } from '../services/customSql.js';
import {
  clearRestrictedSqlPolicy,
  getRestrictedSqlPolicyStatus,
  RestrictedSqlError,
  saveRestrictedSqlPolicy,
  saveRestrictedSqlPolicyInputSchema
} from '../services/restrictedSql.js';
import {
  getDataSourceRulesetPayload,
  parseRulesetConfigTextForSource,
  recalibrateDataSourceDashboards,
  recalibrateRequestSchema,
  saveDataSourceRuleset,
  saveRulesetRequestSchema,
  suggestRulesetForSource
} from '../services/recalibrateService.js';

const router = Router();

router.use(authenticateToken);
router.use(requireGlobalRole([GlobalRole.SUPER_ADMIN]));

const connectionSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional().nullable(),
  host: z.string().min(1),
  port: z.coerce.number().int().min(1).max(65535).default(3306),
  username: z.string().min(1),
  password: z.string().optional().default(''),
  database: z.string().min(1),
  sslEnabled: z.boolean().optional().default(false),
  domainHint: z.string().optional().default('auto'),
  currencySymbol: z.string().min(1).max(6).optional().default('₹'),
  aiExternalConsent: z.boolean().optional().default(false)
});

const sourceSummary = {
  id: true, name: true, lastSyncedAt: true,
  _count: { select: { models: true, relations: true } }
} satisfies Prisma.DataSourceSelect;

type ConnectionIdentity = Pick<z.infer<typeof connectionSchema>, 'host' | 'port' | 'username' | 'database' | 'sslEnabled'>;

async function findSavedConnection(client: Prisma.TransactionClient, identity: ConnectionIdentity) {
  const matches = await client.dataSource.findMany({
    where: identity,
    select: { ...sourceSummary, username: true, database: true },
    orderBy: [{ lastSyncedAt: 'desc' }, { createdAt: 'desc' }]
  });
  // MySQL database and account identifiers can be case-sensitive even if the platform's collation is not.
  return matches.find(source => source.database === identity.database && source.username === identity.username);
}

class ConnectionCancelled extends Error {}

// POST /api/data-sources/connect - Verify and scan before publishing a new source
router.post('/connect', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = connectionSchema.safeParse(req.body);
  if (!parsed.success || !parsed.data.host.trim() || !parsed.data.username.trim() || !parsed.data.database.trim()) {
    return res.status(400).json({ error: 'Enter a MySQL host, valid port, username and database name.' });
  }
  const { name, description, password, domainHint, currencySymbol, aiExternalConsent, ...input } = parsed.data;
  const identity = { ...input, host: input.host.trim().toLowerCase() };
  const isCancelled = () => {
    if (res.destroyed) throw new ConnectionCancelled();
  };
  const savedResponse = (source: NonNullable<Awaited<ReturnType<typeof findSavedConnection>>>) =>
    res.status(409).json({
      code: 'SOURCE_EXISTS',
      error: `A connection for this database and MySQL account is already saved as "${source.name}".`,
      source: {
        id: source.id, name: source.name, database: source.database,
        tableCount: source._count.models, relationCount: source._count.relations,
        ready: Boolean(source.lastSyncedAt && source._count.models)
      }
    });

  try {
    const existing = await findSavedConnection(prisma, identity);
    if (existing) return savedResponse(existing);
    isCancelled();

    const connection = { ...identity, password };
    let models: Awaited<ReturnType<typeof introspectMySQLConnection>>;
    let foreignKeys: Awaited<ReturnType<typeof readMySQLForeignKeys>>;
    try {
      models = await introspectMySQLConnection(connection, false);
      if (!models.length) {
        return res.status(422).json({ error: 'The database has no accessible base tables. Check the database name and grant this MySQL account read access to the tables.' });
      }
      isCancelled();
      foreignKeys = await readMySQLForeignKeys(connection, false);
    } catch (error) {
      if (error instanceof ConnectionCancelled || res.destroyed) return;
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'ER_ACCESS_DENIED_ERROR') {
        return res.status(400).json({ error: 'MySQL denied the connection. Check the username, password and database permissions, then retry.' });
      }
      if (code === 'ETIMEDOUT' || code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
        return res.status(504).json({ error: 'The MySQL scan timed out. Check connectivity to the database and retry.' });
      }
      const detail = error instanceof Error ? error.message : 'Unable to scan the database.';
      return res.status(400).json({ error: `Could not scan the database. ${detail}` });
    }
    isCancelled();

    const encryptedPassword = encrypt(password);
    const result = await saveScannedSource();
    if ('existing' in result && result.existing) return savedResponse(result.existing);
    if (!result.created) return;
    const { created } = result;

    await createAuditLog(req.user!.id, 'CREATE_DATA_SOURCE',
      `Super admin connected and scanned data source: ${created.name} (${identity.database})`, req.ip);
    if (res.destroyed) return;
    let discovery: Awaited<ReturnType<typeof autoLinkHighConfidenceRelations>> | undefined;
    try {
      discovery = await autoLinkHighConfidenceRelations(created.id);
    } catch (error) {
      console.error('Connection wizard relationship discovery failed:', error);
    }
    return res.status(201).json({
      source: created,
      scan: {
        tableCount: models.length,
        declaredCount: foreignKeys.length,
        autoLinkedCount: discovery?.autoLinkedCount ?? 0,
        discoveryMode: discovery?.mode ?? 'unavailable',
        reviewNeeded: discovery?.reviewNeeded ?? [],
        hiddenSensitiveFields: result.hiddenSensitiveFields ?? []
      }
    });

    async function saveScannedSource() {
      // The second lookup and insert share a serializable transaction so concurrent wizard requests cannot both publish.
      for (let attempt = 0; ; attempt++) {
        try {
          return await prisma.$transaction(async tx => {
            const existing = await findSavedConnection(tx, identity);
            if (existing) return { existing };
            isCancelled();
            const created = await tx.dataSource.create({
              data: {
                ...identity,
                name: name?.trim() || `${identity.database} (${identity.host})`,
                description: description || null,
                password: encryptedPassword,
                domainHint,
                currencySymbol,
                aiExternalConsent
              },
              select: { id: true, name: true, database: true }
            });
            const { hiddenSensitiveFields } = await writeDataSourceSchema(tx, created.id, models);
            if (foreignKeys.length) {
              await tx.tableRelation.createMany({
                data: foreignKeys.map(({ fromTable, fromColumn, toTable, toColumn }) =>
                  ({ dataSourceId: created.id, fromTable, fromColumn, toTable, toColumn, confidence: 'high' })),
                skipDuplicates: true
              });
            }
            isCancelled();
            return { created, hiddenSensitiveFields };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 });
        } catch (error) {
          if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034' || attempt >= 2) throw error;
        }
      }
    }
  } catch (error) {
    if (error instanceof ConnectionCancelled || res.destroyed) return;
    console.error('Save scanned data source failed:', error);
    return res.status(500).json({ error: 'Could not save the scanned database. Retry to continue.' });
  }
});

// POST /api/data-sources/test - Test MySQL connectivity
router.post('/test', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dataSourceId } = req.body;

  try {
    if (dataSourceId && !req.body.password) {
      const existing = await prisma.dataSource.findUnique({ where: { id: dataSourceId } });
      if (!existing) {
        return res.status(404).json({ error: 'Data source not found' });
      }
      const info = await testMySQLConnection(
        {
          host: req.body.host || existing.host,
          port: req.body.port || existing.port,
          username: req.body.username || existing.username,
          password: existing.password,
          database: req.body.database || existing.database,
          sslEnabled: req.body.sslEnabled !== undefined ? !!req.body.sslEnabled : existing.sslEnabled
        },
        true
      );
      return res.json({ success: true, ...info });
    }

    const parsed = connectionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Host, port, username, and database are required' });
    }

    const info = await testMySQLConnection(parsed.data, false);
    return res.json({ success: true, ...info });
  } catch (error: any) {
    return res.status(400).json({ error: `Connection failed: ${error.message || 'Unable to reach MySQL server'}` });
  }
});

// GET /api/data-sources - List all connected data sources
router.get('/', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const dataSources = await prisma.dataSource.findMany({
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
        createdAt: true,
        updatedAt: true,
        dashboards: {
          select: {
            id: true,
            name: true,
            description: true,
            createdAt: true
          },
          orderBy: { createdAt: 'desc' }
        },
        _count: {
          select: {
            models: true,
            relations: true,
            dashboards: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const formatted = dataSources.map(({ rulesetJson, ...ds }) => {
      const parsed = parseDataSourceRuleset(rulesetJson);
      const rulesetRuleCount =
        parsed.activeFilters.length +
        parsed.canonicalColumns.length +
        parsed.hiddenColumns.length +
        parsed.requiredGroupBy.length +
        parsed.enumMappings.length +
        (parsed.existsRules?.length || 0);
      return { ...ds, rulesetRuleCount };
    });

    return res.json(formatted);
  } catch (error) {
    console.error('List data sources error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/data-sources/:id - Get full details (schema + relations + dashboards, no password)
router.get('/:id', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const dataSource = await prisma.dataSource.findUnique({
      where: { id },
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
        createdAt: true,
        updatedAt: true,
        models: {
          include: {
            fields: true
          },
          orderBy: { name: 'asc' }
        },
        relations: {
          orderBy: { createdAt: 'desc' }
        },
        dashboards: {
          select: {
            id: true,
            name: true,
            description: true,
            createdAt: true
          }
        }
      }
    });

    if (!dataSource) {
      return res.status(404).json({ error: 'Data source not found' });
    }

    return res.json(dataSource);
  } catch (error) {
    console.error('Get data source error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/data-sources - Create a new data source
router.post('/', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = connectionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid name, host, port, username, and database are required' });
  }

  const data = parsed.data;
  const dsName = data.name?.trim() || `${data.database} (${data.host})`;

  try {
    const created = await prisma.dataSource.create({
      data: {
        name: dsName,
        description: data.description || null,
        host: data.host,
        port: data.port,
        username: data.username,
        password: data.password ? encrypt(data.password) : '',
        database: data.database,
        sslEnabled: data.sslEnabled,
        domainHint: data.domainHint || 'auto',
        currencySymbol: data.currencySymbol || '₹',
        aiExternalConsent: !!data.aiExternalConsent
      },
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
        createdAt: true,
        updatedAt: true
      }
    });

    await createAuditLog(
      req.user!.id,
      'CREATE_DATA_SOURCE',
      `Super admin connected data source: ${created.name} (${created.database})`,
      req.ip
    );

    return res.status(201).json(created);
  } catch (error) {
    console.error('Create data source error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

const updateDataSourceSchema = z.object({
  name: z.string().trim().min(1, 'Data source name cannot be empty').max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  host: z.string().trim().min(1).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  username: z.string().trim().min(1).optional(),
  password: z.string().optional(),
  database: z.string().trim().min(1).optional(),
  sslEnabled: z.boolean().optional(),
  domainHint: z.string().trim().min(1).max(40).optional(),
  currencySymbol: z.string().trim().min(1, 'Currency cannot be empty').max(6).optional(),
  aiExternalConsent: z.boolean().optional()
});

// PUT /api/data-sources/:id - Update data source settings
router.put('/:id', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const parsedBody = updateDataSourceSchema.safeParse(req.body);
  if (!parsedBody.success) {
    return res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Invalid data source update payload' });
  }
  const { name, description, host, port, username, password, database, sslEnabled, domainHint, currencySymbol, aiExternalConsent } = parsedBody.data;

  try {
    const existing = await prisma.dataSource.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Data source not found' });
    }

    const nextHost = host !== undefined ? host : existing.host;
    const nextPort = port !== undefined ? port : existing.port;
    const nextUsername = username !== undefined ? username : existing.username;
    const nextDatabase = database !== undefined ? database : existing.database;
    const nextSsl = sslEnabled !== undefined ? !!sslEnabled : existing.sslEnabled;
    const hasNewPassword = password !== undefined && password !== '';

    const connectionChanged =
      nextHost !== existing.host ||
      nextPort !== existing.port ||
      nextUsername !== existing.username ||
      nextDatabase !== existing.database ||
      nextSsl !== existing.sslEnabled ||
      hasNewPassword;

    const metadata = {
      name,
      description,
      domainHint,
      currencySymbol,
      ...(aiExternalConsent !== undefined ? { aiExternalConsent: !!aiExternalConsent } : {})
    };
    const select = {
      id: true, name: true, description: true, host: true, port: true, username: true, database: true,
      sslEnabled: true, domainHint: true, currencySymbol: true, aiExternalConsent: true, lastSyncedAt: true, createdAt: true, updatedAt: true
    } as const;
    let updated;
    if (connectionChanged) {
      if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
        return res.status(400).json({ error: 'Valid port number (1-65535) is required' });
      }
      const proposed = {
        host: nextHost, port: nextPort, username: nextUsername,
        password: hasNewPassword ? password : decrypt(existing.password),
        database: nextDatabase, sslEnabled: nextSsl
      };
      let candidateModels;
      let connection;
      try {
        candidateModels = await introspectMySQLConnection(proposed, false);
        if (!candidateModels.length) return res.status(400).json({ error: 'The proposed connection has no readable tables. The existing source was kept.' });
        connection = await createReadOnlyCustomerConnection({
          host: proposed.host, port: proposed.port, user: proposed.username, password: proposed.password,
          database: proposed.database, sslEnabled: proposed.sslEnabled, connectTimeout: 8000
        });
      } catch (connErr: any) {
        return res.status(400).json({
          error: `Connection check failed — existing credentials were kept. ${connErr?.message || 'Unable to reach MySQL server.'}`
        });
      }
      try {
        const candidate = connection;
        updated = await prisma.$transaction(async tx => {
          await tx.dataSource.update({
            where: { id, updatedAt: existing.updatedAt },
            data: {
              ...metadata, host: proposed.host, port: proposed.port, username: proposed.username,
              password: hasNewPassword ? encrypt(proposed.password) : existing.password,
              database: proposed.database, sslEnabled: proposed.sslEnabled
            }
          });
          await writeDataSourceSchema(tx, id, candidateModels, {
            verifySql: (sql, parameters, templateId) => verifyCustomSqlSource(id, sql, proposed, parameters, templateId),
            verifyFields: async (table, fields) => {
              const projection = fields.length ? fields.map(field => escapeId(field, true)).join(', ') : '*';
              await candidate.query({ sql: `SELECT ${projection} FROM ${escapeId(table, true)} LIMIT 0`, timeout: 10000 });
            }
          });
          return tx.dataSource.findUniqueOrThrow({ where: { id }, select });
        }, { maxWait: 10000, timeout: 60000 });
      } finally {
        await connection.end().catch(error => console.error('Close source verification connection failed:', error));
      }
      await dbPoolManager.closePool(id).catch(error => console.error('Close prior source pool failed:', error));
    } else {
      updated = await prisma.dataSource.update({ where: { id }, data: metadata, select });
    }

    await createAuditLog(
      req.user!.id,
      'UPDATE_DATA_SOURCE',
      `Super admin updated data source: ${updated.name}`,
      req.ip
    );
    authorizedQueryCache.invalidateDataSource(id);

    return res.json(updated);
  } catch (error) {
    if (error instanceof SourceCompatibilityError) {
      return res.status(409).json({ error: error.message, affected: error.affected });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return res.status(409).json({ error: 'The source changed while this update was being verified. Reload it and retry.' });
    }
    console.error('Update data source error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/data-sources/:id - Remove data source
router.delete('/:id', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const existing = await prisma.dataSource.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Data source not found' });
    }

    await dbPoolManager.closePool(id);
    await prisma.dataSource.delete({ where: { id } });

    await createAuditLog(
      req.user!.id,
      'DELETE_DATA_SOURCE',
      `Super admin deleted data source: ${existing.name}`,
      req.ip
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('Delete data source error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/data-sources/:id/introspect - Introspect live MySQL, classify columns, and auto-discover relations
router.post('/:id/introspect', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const dataSource = await prisma.dataSource.findUnique({ where: { id } });
    if (!dataSource) {
      return res.status(404).json({ error: 'Data source not found' });
    }

    const t0 = Date.now();
    const parsedModels = await introspectMySQLConnection(dataSource);
    const tMysql = Date.now();
    const syncResult = await syncDataSourceSchema(id, parsedModels, { verifyLiveSql: true });
    const tSync = Date.now();
    await syncMySQLRelations(id, dataSource);
    const tFk = Date.now();
    const discovery = await autoLinkHighConfidenceRelations(id);
    const tDone = Date.now();

    console.log(
      `[Introspect:${dataSource.database}] tables=${parsedModels.length} mysql=${tMysql - t0}ms prismaSync=${tSync - tMysql}ms fkSync=${tFk - tSync}ms discovery=${tDone - tFk}ms total=${tDone - t0}ms`
    );

    await createAuditLog(
      req.user!.id,
      'INTROSPECT_DATABASE',
      `Super admin introspected data source ${dataSource.name} (${parsedModels.length} tables, ${discovery.autoLinkedCount} auto-linked relations)`,
      req.ip
    );

    return res.json({
      success: true,
      tableCount: parsedModels.length,
      models: parsedModels,
      hiddenSensitiveFields: syncResult.hiddenSensitiveFields,
      autoLinkedCount: discovery.autoLinkedCount,
      discoveryMode: discovery.mode,
      reviewNeeded: discovery.reviewNeeded
    });
  } catch (error: any) {
    if (error instanceof SourceCompatibilityError) {
      return res.status(409).json({ error: error.message, affected: error.affected });
    }
    console.error('Data source introspection error:', error);
    return res.status(500).json({ error: `Introspection failed: ${error.message || error}` });
  }
});

// POST /api/data-sources/:id/upload-schema - Parse & sync Prisma schema text
router.post('/:id/upload-schema', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { schemaText } = req.body;

  if (!schemaText) {
    return res.status(400).json({ error: 'schemaText is required' });
  }

  try {
    const dataSource = await prisma.dataSource.findUnique({ where: { id } });
    if (!dataSource) {
      return res.status(404).json({ error: 'Data source not found' });
    }

    const parsedModels = parsePrismaSchemaText(schemaText);
    const syncResult = await syncDataSourceSchema(id, parsedModels);
    const discovery = await autoLinkHighConfidenceRelations(id);

    await createAuditLog(
      req.user!.id,
      'UPLOAD_PRISMA_SCHEMA',
      `Super admin uploaded Prisma schema for data source: ${dataSource.name}`,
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
    console.error('Prisma upload error:', error);
    return res.status(500).json({ error: `Schema parsing failed: ${error.message || error}` });
  }
});

// PUT /api/data-sources/:id/schema-config - Update visibility, labels, and semantic roles
router.put('/:id/schema-config', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { config } = req.body;

  if (!config || !Array.isArray(config.models)) {
    return res.status(400).json({ error: 'Invalid configuration format' });
  }

  try {
    const dataSource = await prisma.dataSource.findUnique({ where: { id } });
    if (!dataSource) {
      return res.status(404).json({ error: 'Data source not found' });
    }

    await saveDataSourceSchemaConfig(id, config.models);

    await createAuditLog(
      req.user!.id,
      'UPDATE_SCHEMA_CONFIG',
      `Super admin updated schema config for data source: ${dataSource.name}`,
      req.ip
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('Save data source schema config error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/data-sources/:id/relation-suggestions - Run 3-signal relation discovery
router.get('/:id/relation-suggestions', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const result = await discoverDataSourceRelations(id);
    return res.json(result);
  } catch (error: any) {
    console.error('Data source relation discovery error:', error);
    return res.status(500).json({ error: error.message || 'Failed to discover relations' });
  }
});

// GET /api/data-sources/:id/ruleset
router.get('/:id/ruleset', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const payload = await getDataSourceRulesetPayload(req.params.id);
    return res.set('Cache-Control', 'no-store').json(payload);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to load data source ruleset';
    return res.status(/not found/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

// PUT /api/data-sources/:id/ruleset
router.put('/:id/ruleset', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = saveRulesetRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide a valid domainContext and ruleset payload.' });
  }
  try {
    const result = await saveDataSourceRuleset(req.params.id, req.user!.id, parsed.data);
    return res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to save data source ruleset';
    return res.status(/not found/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

// POST /api/data-sources/:id/ruleset/suggest
router.post('/:id/ruleset/suggest', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const suggested = await suggestRulesetForSource(req.params.id);
    return res.json(suggested);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to suggest ruleset from schema';
    return res.status(/not found/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

// POST /api/data-sources/:id/ruleset/parse-text
router.post('/:id/ruleset/parse-text', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = z.object({ rawText: z.string().min(1).max(60_000) }).strict().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide config or DB context text to parse.' });
  }
  try {
    const result = await parseRulesetConfigTextForSource(req.params.id, parsed.data.rawText);
    return res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to parse config text';
    return res.status(/not found/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

// POST /api/data-sources/:id/recalibrate
router.post('/:id/recalibrate', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = recalibrateRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid recalibration options.' });
  }
  try {
    const result = await recalibrateDataSourceDashboards(req.params.id, req.user!.id, parsed.data);
    return res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to recalibrate dashboards';
    return res.status(/not found/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

// GET /api/data-sources/:id/restricted-sql - Read Restricted SQL connection & approved views status
router.get('/:id/restricted-sql', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const ds = await prisma.dataSource.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!ds) return res.status(404).json({ error: 'Data source not found' });
    const status = await getRestrictedSqlPolicyStatus(req.params.id);
    return res.json(status);
  } catch (error) {
    console.error('Fetch restricted SQL policy error:', error);
    return res.status(500).json({ error: 'Failed to load restricted SQL configuration' });
  }
});

// PUT /api/data-sources/:id/restricted-sql - Validate live & save encrypted Restricted SQL account + view allowlist
router.put('/:id/restricted-sql', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = saveRestrictedSqlPolicyInputSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide a restricted SQL username and approved views map.' });
  }
  try {
    const status = await saveRestrictedSqlPolicy(req.params.id, parsed.data);
    await createAuditLog(
      req.user!.id,
      'UPDATE_RESTRICTED_SQL_POLICY',
      `Super admin configured restricted SQL views (${Object.keys(parsed.data.views).join(', ')}) for data source ${req.params.id}`,
      req.ip
    );
    authorizedQueryCache.invalidateDataSource(req.params.id);
    return res.json(status);
  } catch (error) {
    if (error instanceof RestrictedSqlError) {
      return res.status(422).json({ error: error.message });
    }
    const msg = error instanceof Error ? error.message : 'Could not save restricted SQL policy.';
    return res.status(/not found/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

// DELETE /api/data-sources/:id/restricted-sql - Clear saved Restricted SQL DB policy
router.delete('/:id/restricted-sql', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const ds = await prisma.dataSource.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!ds) return res.status(404).json({ error: 'Data source not found' });
    const status = await clearRestrictedSqlPolicy(req.params.id);
    await createAuditLog(
      req.user!.id,
      'CLEAR_RESTRICTED_SQL_POLICY',
      `Super admin cleared DB restricted SQL policy for data source ${req.params.id}`,
      req.ip
    );
    authorizedQueryCache.invalidateDataSource(req.params.id);
    return res.json(status);
  } catch (error) {
    console.error('Clear restricted SQL policy error:', error);
    return res.status(500).json({ error: 'Failed to clear restricted SQL configuration' });
  }
});

// GET /api/data-sources/:id/schema-drift
router.get('/:id/schema-drift', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const report = await detectDataSourceSchemaDrift(req.params.id);
    return res.json(report);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to check live schema drift';
    return res.status(/not found/i.test(msg) ? 404 : 400).json({ error: msg });
  }
});

export default router;
