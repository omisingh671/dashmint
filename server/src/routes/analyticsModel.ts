import { Router, Response } from 'express';
import { GlobalRole } from '@prisma/client';
import { escapeId, type RowDataPacket } from 'mysql2';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { authenticateToken, requireGlobalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { executeWidgetQuery } from '../services/biQuery.js';
import { dbPoolManager } from '../services/query.js';
import { decimalEvidence, measureDefinitionSchema } from '../services/semanticMeasures.js';
import { readReportSqlInputs } from '../lib/sqlParameters.js';
import { assertSafeReadOnlySelectSql } from '../lib/sqlSafety.js';
import { verifyCustomSqlSource } from '../services/customSql.js';

const router = Router();
router.use(authenticateToken, requireGlobalRole([GlobalRole.SUPER_ADMIN]));

const publishSchema = z.object({
  name: z.string().trim().min(1).max(120),
  definition: measureDefinitionSchema,
  expected: z.string().trim().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/).max(80).nullable(),
  evidence: z.string().trim().min(1).max(1000)
}).strict();

const sourceFor = (dashboardId: string) => prisma.dashboard.findUnique({ where: { id: dashboardId }, select: { dataSourceId: true } });

router.get('/:dashboardId/sql-templates', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const dashboard = await sourceFor(req.params.dashboardId);
    if (!dashboard?.dataSourceId) return res.status(404).json({ error: 'Connect a data source first.' });
    const revisions = await prisma.sqlTemplateRevision.findMany({
      where: { dataSourceId: dashboard.dataSourceId }, orderBy: [{ name: 'asc' }, { revision: 'desc' }], take: 100
    });
    return res.set('Cache-Control', 'no-store').json(revisions);
  } catch {
    return res.status(503).json({ error: 'The SQL template catalog is unavailable. Check the platform schema.' });
  }
});

router.post('/:dashboardId/sql-templates', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(120), statement: z.string().max(15000), sqlParameters: z.array(z.unknown()) }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a template name, SQL statement and parameter declarations.' });
  try {
    const dashboard = await sourceFor(req.params.dashboardId);
    if (!dashboard?.dataSourceId) return res.status(404).json({ error: 'Connect a data source first.' });
    const { dataSourceId } = dashboard;
    const { name, statement: rawSql, sqlParameters } = parsed.data;
    const { parameters } = readReportSqlInputs(JSON.stringify({ sqlParameters }));
    const statement = assertSafeReadOnlySelectSql(rawSql);
    await verifyCustomSqlSource(dataSourceId, statement, undefined, parameters);
    const revision = await prisma.$transaction(async tx => {
      const current = await tx.dashboard.findUnique({ where: { id: req.params.dashboardId }, select: { dataSourceId: true } });
      if (current?.dataSourceId !== dataSourceId) return null;
      const last = await tx.sqlTemplateRevision.findFirst({ where: { dataSourceId, name }, orderBy: { revision: 'desc' } });
      return tx.sqlTemplateRevision.create({ data: {
        dataSourceId, name, revision: (last?.revision ?? 0) + 1, statement, parameters, createdById: req.user!.id
      } });
    });
    return revision ? res.status(201).json(revision) : res.status(409).json({ error: 'The dashboard source changed. Review the template again.' });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return res.status(409).json({ error: 'Another SQL template revision was published. Reload and try again.' });
    }
    return res.status(422).json({ error: error instanceof Error ? error.message : 'The SQL template could not be checked.' });
  }
});

router.get('/:dashboardId/measures', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const dashboard = await sourceFor(req.params.dashboardId);
    if (!dashboard?.dataSourceId) return res.status(404).json({ error: 'Connect a data source first.' });
    const revisions = await prisma.measureRevision.findMany({
      where: { dataSourceId: dashboard.dataSourceId }, orderBy: [{ name: 'asc' }, { revision: 'desc' }], take: 100
    });
    return res.json(revisions);
  } catch {
    return res.status(503).json({ error: 'The measure catalog is unavailable. Check the platform schema.' });
  }
});

router.post('/:dashboardId/measures', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = publishSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A complete measure definition and an independent expected result are required.' });
  const { dashboardId } = req.params;
  const dashboard = await sourceFor(dashboardId);
  if (!dashboard?.dataSourceId) return res.status(404).json({ error: 'Connect a data source first.' });
  const { dataSourceId } = dashboard;
  const { name, definition, expected, evidence } = parsed.data;
  try {
    const result = await executeWidgetQuery(dashboardId, {
      baseTable: definition.table
    }, { widgetType: 'kpi', measureDefinition: definition });
    const value: unknown = result.data[0]?.metric_val;
    if (value !== null && typeof value !== 'number' && typeof value !== 'string') {
      return res.status(422).json({ error: 'The measure query must produce one scalar result.' });
    }
    if (decimalEvidence(value) !== decimalEvidence(expected)) {
      return res.status(422).json({ error: 'The calculated value differs from the independent expected value.' });
    }
    const revision = await prisma.$transaction(async tx => {
      const current = await tx.dashboard.findUnique({ where: { id: dashboardId }, select: { dataSourceId: true } });
      if (current?.dataSourceId !== dataSourceId) return null;
      const last = await tx.measureRevision.findFirst({ where: { dataSourceId, name }, orderBy: { revision: 'desc' } });
      return tx.measureRevision.create({ data: {
        dataSourceId, name, revision: (last?.revision ?? 0) + 1, definition,
        evidence: {
          expected, observed: decimalEvidence(value), context: 'base filters', reference: evidence,
          ...(result.snapshot && { snapshot: { ...result.snapshot } })
        },
        reviewedById: req.user!.id
      } });
    });
    return revision ? res.status(201).json(revision) : res.status(409).json({ error: 'The dashboard source changed. Review the measure again.' });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return res.status(409).json({ error: 'Another revision was published. Review the updated list and try again.' });
    }
    return res.status(422).json({ error: error instanceof Error ? error.message : 'The measure could not be checked.' });
  }
});

router.get('/:dashboardId/profile', async (req: AuthenticatedRequest, res: Response) => {
  const table = z.string().min(1).max(64).safeParse(req.query.table);
  if (!table.success) return res.status(400).json({ error: 'Choose a visible table.' });
  const dashboard = await sourceFor(req.params.dashboardId);
  if (!dashboard?.dataSourceId) return res.status(404).json({ error: 'Connect a data source first.' });
  const model = await prisma.schemaModel.findFirst({ where: { dataSourceId: dashboard.dataSourceId, name: table.data, isVisible: true },
    include: { fields: { orderBy: [{ isPrimaryKey: 'desc' }, { name: 'asc' }] } } });
  const columns = model?.fields.filter(field => field.isVisible).slice(0, 16) ?? [];
  if (!model || !columns.length) return res.status(404).json({ error: 'No visible fields are available for this table.' });
  const keys = model.fields.filter(field => field.isPrimaryKey);
  const ordered = keys.length > 0 && keys.every(field => field.isVisible);
  const order = ordered ? `ORDER BY ${keys.map(field => escapeId(field.name, true)).join(', ')}` : '';
  const metrics = columns.flatMap((column, index) => {
    const field = escapeId(column.name, true);
    const expressions = [`COUNT(${field}) AS known_${index}`, `COUNT(DISTINCT ${field}) AS distinct_${index}`];
    if (/^(tinyint|smallint|mediumint|int|bigint|decimal|numeric|float|double|real)/i.test(column.type)) {
      expressions.push(`CAST(MIN(${field}) AS CHAR) AS min_${index}`, `CAST(MAX(${field}) AS CHAR) AS max_${index}`);
    }
    if (/^(date|timestamp)/i.test(column.type)) {
      expressions.push(`COUNT(CASE WHEN LEFT(CAST(${field} AS CHAR), 10) = '0000-00-00' THEN 1 END) AS invalid_${index}`);
    }
    return expressions;
  });
  try {
    const pool = await dbPoolManager.getPool(dashboard.dataSourceId);
    const project = columns.map(field => escapeId(field.name, true)).join(', ');
    const [rows] = await pool.query<RowDataPacket[]>({
      sql: `SELECT /*+ MAX_EXECUTION_TIME(3000) */ COUNT(*) AS sampled, ${metrics.join(', ')}
            FROM (SELECT ${project} FROM ${escapeId(model.name, true)} ${order} LIMIT 1000) AS sample_rows`,
      timeout: 4000
    });
    const result = rows[0];
    return res.json({ sampled: result.sampled, method: ordered ? 'primary key order' : 'source row order', columnLimit: 16, rowLimit: 1000,
      columns: columns.map((column, index) => ({ field: column.name, label: column.displayName,
        nulls: Number(result.sampled) - Number(result[`known_${index}`]), distinct: result[`distinct_${index}`],
        min: result[`min_${index}`], max: result[`max_${index}`], invalidDates: result[`invalid_${index}`] })) });
  } catch {
    return res.status(422).json({ error: 'The sample could not be profiled within the query budget.' });
  }
});

export default router;
