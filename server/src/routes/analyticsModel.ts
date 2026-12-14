import { Router, Response } from 'express';
import { GlobalRole } from '@prisma/client';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { authenticateToken, requireGlobalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { executeWidgetQuery } from '../services/biQuery.js';
import { authorizedQueryCache } from '../services/queryCache.js';
import { decimalEvidence, measureDefinitionSchema } from '../services/semanticMeasures.js';
import { readReportSqlInputs } from '../lib/sqlParameters.js';
import { assertSafeReadOnlySelectSql } from '../lib/sqlSafety.js';
import { verifyCustomSqlSource } from '../services/customSql.js';
import { profileDataSourceQuality, profileSingleTable } from '../services/schemaProfiler.js';
import {
  approveAndPublishMeasureDraft,
  discoverSemanticCatalog,
  getSemanticCatalog,
  previewMeasureDraft,
  reviewMeasureDraft,
  saveManualMeasureDraft,
  saveSemanticDimension,
  transitionSemanticDimensionStatus,
  updateSourceFiscalStartMonth
} from '../services/semanticUnderstander.js';
import {
  discardDraftDashboard,
  generateDraftFromRecommendations,
  generateRecommendations,
  listRecommendationsAndWorkflow,
  publishDraftDashboard,
  updateRecommendationItem,
  validateAcceptedRecommendations
} from '../services/recommendationEngine.js';
import {
  applyMeasuresAssistantPlan,
  proposeMeasuresAndRulesetPlan
} from '../services/measuresAssistant.js';
import {
  getDashboardDataSourceId,
  getDataSourceRulesetPayload,
  parseRulesetConfigTextForSource,
  recalibrateDashboard,
  recalibrateRequestSchema,
  saveDataSourceRuleset,
  saveRulesetRequestSchema,
  suggestRulesetForSource
} from '../services/recalibrateService.js';

const router = Router();
router.use(authenticateToken, requireGlobalRole([GlobalRole.SUPER_ADMIN]));

router.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.on('finish', () => {
      const dashId = req.path.split('/').filter(Boolean)[0];
      if (res.statusCode < 400 && dashId) {
        authorizedQueryCache.invalidateDashboard(dashId);
      }
    });
  }
  next();
});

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
  try {
    const profile = await profileSingleTable(dashboard.dataSourceId, model);
    return res.json(profile);
  } catch {
    return res.status(422).json({ error: 'The sample could not be profiled within the query budget.' });
  }
});

router.get('/:dashboardId/quality-summary', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const refresh = req.query.refresh === 'true';
    const summary = await profileDataSourceQuality(req.params.dashboardId, { refresh });
    return res.json(summary);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The database quality summary could not be computed.';
    const status = /connect a data source/i.test(message) ? 404 : 422;
    return res.status(status).json({ error: message });
  }
});

router.get('/:dashboardId/semantic', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const catalog = await getSemanticCatalog(req.params.dashboardId);
    return res.set('Cache-Control', 'no-store').json(catalog);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not load the semantic catalog.';
    return res.status(/connect a data source/i.test(message) ? 404 : 422).json({ error: message });
  }
});

router.post('/:dashboardId/semantic/discover', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ useAi: z.boolean().optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid discovery payload.' });
  try {
    const result = await discoverSemanticCatalog(req.params.dashboardId, { useAi: parsed.data.useAi });
    return res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Semantic discovery failed.';
    return res.status(/connect a data source/i.test(message) ? 404 : 422).json({ error: message });
  }
});

router.put('/:dashboardId/semantic/fiscal', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ fiscalStartMonth: z.number().int().min(1).max(12) }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Fiscal start month must be between 1 and 12.' });
  try {
    const profile = await updateSourceFiscalStartMonth(req.params.dashboardId, parsed.data.fiscalStartMonth);
    return res.json(profile);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not update fiscal calendar.' });
  }
});

router.post('/:dashboardId/semantic/measures/drafts', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(120),
    definition: measureDefinitionSchema,
    purpose: z.string().trim().min(1).max(400),
    assumptions: z.string().trim().max(400).optional()
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a valid measure name, definition, and purpose.' });
  try {
    const draft = await saveManualMeasureDraft(req.params.dashboardId, parsed.data);
    return res.status(201).json(draft);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not save measure draft.' });
  }
});

router.post('/:dashboardId/semantic/measures/drafts/:draftId/preview', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const preview = await previewMeasureDraft(req.params.dashboardId, req.params.draftId);
    return res.json(preview);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not preview draft measure.' });
  }
});

router.put('/:dashboardId/semantic/measures/drafts/:draftId/review', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({
    status: z.enum(['draft', 'reviewed', 'rejected']),
    name: z.string().trim().min(1).max(120).optional(),
    purpose: z.string().trim().min(1).max(400).optional(),
    assumptions: z.string().trim().max(400).optional(),
    definition: z.unknown().optional()
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid measure review payload.' });
  try {
    const draft = await reviewMeasureDraft(req.params.dashboardId, req.params.draftId, req.user!.id, parsed.data);
    return res.json(draft);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not update measure review.' });
  }
});

router.post('/:dashboardId/semantic/measures/drafts/:draftId/approve', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({
    expected: z.string().trim().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/).max(80).nullable(),
    evidence: z.string().trim().min(1).max(1000)
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply expected value and reconciliation evidence to approve.' });
  try {
    const published = await approveAndPublishMeasureDraft(req.params.dashboardId, req.params.draftId, req.user!.id, parsed.data);
    return res.status(201).json(published);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return res.status(409).json({ error: 'Another revision was published. Reload and try again.' });
    }
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not approve and publish measure.' });
  }
});

router.post('/:dashboardId/semantic/dimensions', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(400),
    role: z.enum(['categorical', 'time', 'hierarchy', 'geo', 'currency']),
    table: z.string().trim().min(1).max(64),
    field: z.string().trim().min(1).max(64),
    hierarchy: z.array(z.object({
      table: z.string().trim().min(1).max(64),
      field: z.string().trim().min(1).max(64),
      label: z.string().trim().min(1).max(80)
    }).strict()).max(6).optional(),
    fiscalStartMonth: z.number().int().min(1).max(12).optional(),
    assumptions: z.string().trim().max(400).optional(),
    status: z.enum(['draft', 'reviewed', 'approved', 'rejected']).optional()
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a valid dimension name, table, field, and description.' });
  try {
    const dim = await saveSemanticDimension(req.params.dashboardId, req.user!.id, parsed.data);
    return res.status(201).json(dim);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not save semantic dimension.' });
  }
});

router.put('/:dashboardId/semantic/dimensions/:dimensionId/status', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({
    status: z.enum(['draft', 'reviewed', 'approved', 'rejected']),
    fiscalStartMonth: z.number().int().min(1).max(12).optional()
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid dimension status payload.' });
  try {
    const dim = await transitionSemanticDimensionStatus(req.params.dashboardId, req.params.dimensionId, req.user!.id, parsed.data);
    return res.json(dim);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not update dimension status.' });
  }
});

router.get('/:dashboardId/recommendations', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await listRecommendationsAndWorkflow(req.params.dashboardId);
    return res.set('Cache-Control', 'no-store').json(data);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not load recommendations.' });
  }
});

router.post('/:dashboardId/recommendations/generate', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ useAi: z.boolean().optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid recommendation generation payload.' });
  try {
    const result = await generateRecommendations(req.params.dashboardId, { useAi: parsed.data.useAi });
    return res.json(result);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not generate recommendations.' });
  }
});

router.post('/:dashboardId/recommendations/bulk-status', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({
    status: z.enum(['pending', 'accepted', 'rejected']),
    fromStatus: z.enum(['pending', 'accepted', 'rejected']).optional()
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Supply target recommendation status.' });
  try {
    const updated = await prisma.dashboardRecommendation.updateMany({
      where: {
        dashboardId: req.params.dashboardId,
        status: parsed.data.fromStatus ?? 'pending'
      },
      data: {
        status: parsed.data.status,
        reviewedById: req.user!.id,
        reviewedAt: new Date()
      }
    });
    return res.json({ updatedCount: updated.count });
  } catch {
    return res.status(422).json({ error: 'Could not update recommendation statuses.' });
  }
});

router.put('/:dashboardId/recommendations/:recId', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({
    status: z.enum(['pending', 'accepted', 'rejected']).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    pageName: z.string().trim().min(1).max(80).optional(),
    purpose: z.string().trim().min(1).max(400).optional(),
    assumptions: z.string().trim().max(400).optional(),
    specJson: z.unknown().optional()
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid recommendation update payload.' });
  try {
    const updated = await updateRecommendationItem(req.params.dashboardId, req.params.recId, req.user!.id, parsed.data);
    return res.json(updated);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not update recommendation.' });
  }
});

router.post('/:dashboardId/recommendations/validate', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ recIds: z.array(z.string().uuid()).max(30).optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid validation request.' });
  try {
    const report = await validateAcceptedRecommendations(req.params.dashboardId, parsed.data.recIds);
    return res.json(report);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Validation failed.' });
  }
});

router.post('/:dashboardId/recommendations/generate-draft', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await generateDraftFromRecommendations(req.params.dashboardId, req.user!.id);
    return res.status(201).json(result);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not generate draft dashboard.' });
  }
});

router.post('/:dashboardId/recommendations/publish', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ replacePublished: z.boolean().optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid publish request.' });
  try {
    const result = await publishDraftDashboard(req.params.dashboardId, req.user!.id, {
      replacePublished: parsed.data.replacePublished
    });
    return res.json(result);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not publish draft dashboard.' });
  }
});

router.delete('/:dashboardId/recommendations/draft', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await discardDraftDashboard(req.params.dashboardId);
    return res.json(result);
  } catch {
    return res.status(422).json({ error: 'Could not discard draft pages.' });
  }
});

router.get('/:dashboardId/ruleset', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const dataSourceId = await getDashboardDataSourceId(req.params.dashboardId);
    const payload = await getDataSourceRulesetPayload(dataSourceId);
    return res.set('Cache-Control', 'no-store').json(payload);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Could not load ruleset.';
    return res.status(/connect a data source/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

router.put('/:dashboardId/ruleset', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = saveRulesetRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a valid domainContext and ruleset payload.' });
  try {
    const dataSourceId = await getDashboardDataSourceId(req.params.dashboardId);
    const saved = await saveDataSourceRuleset(dataSourceId, req.user!.id, parsed.data);
    return res.json(saved);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Could not save ruleset.';
    return res.status(/connect a data source/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

router.post('/:dashboardId/ruleset/suggest', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const dataSourceId = await getDashboardDataSourceId(req.params.dashboardId);
    const suggested = await suggestRulesetForSource(dataSourceId);
    return res.json(suggested);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Could not suggest ruleset.';
    return res.status(/connect a data source/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

router.post('/:dashboardId/ruleset/parse-text', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ rawText: z.string().min(1).max(60_000) }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide config text to parse.' });
  try {
    const dataSourceId = await getDashboardDataSourceId(req.params.dashboardId);
    const result = await parseRulesetConfigTextForSource(dataSourceId, parsed.data.rawText);
    return res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Could not parse ruleset text.';
    return res.status(/connect a data source/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

router.post('/:dashboardId/recalibrate', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = recalibrateRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid recalibration options.' });
  try {
    const result = await recalibrateDashboard(req.params.dashboardId, req.user!.id, parsed.data);
    return res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Dashboard recalibration failed.';
    return res.status(/connect a data source/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

router.post('/:dashboardId/measures/assistant', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = z.object({ instruction: z.string().max(4000).optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Provide a valid instruction up to 4000 characters.' });
  try {
    const proposal = await proposeMeasuresAndRulesetPlan(req.params.dashboardId, parsed.data.instruction);
    return res.json(proposal);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Assistant analysis failed.';
    return res.status(/connect a data source/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

router.post('/:dashboardId/measures/assistant/apply', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const applied = await applyMeasuresAssistantPlan(req.params.dashboardId, req.user!.id, req.body);
    return res.json(applied);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Could not apply assistant plan.';
    return res.status(/connect a data source/i.test(msg) ? 404 : 422).json({ error: msg });
  }
});

export default router;
