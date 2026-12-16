import { Router, Response } from 'express';
import prisma from '../lib/prisma.js';
import { authenticateToken, getDashboardRowFiltersForUser, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { createAuditLog } from '../services/audit.js';
import { GlobalRole, Prisma } from '@prisma/client';
import {
  getReportRecords, prepareReportRecords, ReportFilterReviewRequired, ReportJoinReviewRequired, ReportSourceUnavailable
} from '../services/query.js';
import { isMissingMySqlObject } from '../lib/customerMysql.js';
import { executeCustomSqlReport, prepareCustomSqlReport, verifyDashboardSql } from '../services/customSql.js';
import { restrictedSqlError } from '../services/restrictedSql.js';
import { assertSafeReadOnlySelectSql } from '../lib/sqlSafety.js';
import { sendCsv } from '../services/csv.js';
import { ReportGrainError } from '../services/reportGrain.js';
import { CurrencyScopeError } from '../services/currencyScope.js';
import { MeasureReviewRequired } from '../services/semanticMeasures.js';
import { readReportSqlInputs, SqlParameterError } from '../lib/sqlParameters.js';

const router = Router();
const unusableSourceResponse = {
  code: 'REPORT_SOURCE_UNAVAILABLE',
  error: 'This report references a table or field that is unavailable. Ask a super admin to review the connected source and report fields.'
};

function sqlReviewResponse(error: unknown, status: number, isAuthor: boolean, res: Response) {
  if (error instanceof SqlParameterError) {
    res.status(status).json({ code: 'SQL_PARAMETER_REVIEW_REQUIRED', error: isAuthor ? error.message : 'A report SQL parameter requires author review.' });
    return true;
  }
  if (error instanceof MeasureReviewRequired) {
    res.status(status).json({ code: 'MEASURE_REVIEW_REQUIRED', error: isAuthor ? error.message : 'A report measure requires author review.' });
    return true;
  }
  const issue = restrictedSqlError(error);
  if (!issue) return false;
  res.status(status).json({ code: issue.code, error: isAuthor ? issue.message : 'This SQL report requires source review by a super admin.' });
  return true;
}

function isReportReviewRequired(error: unknown): error is ReportFilterReviewRequired | ReportJoinReviewRequired {
  return error instanceof ReportFilterReviewRequired || error instanceof ReportJoinReviewRequired;
}

function reportReviewResponse(error: ReportFilterReviewRequired | ReportJoinReviewRequired, isAuthor: boolean) {
  const subject = error instanceof ReportFilterReviewRequired ? 'filter' : 'join';
  return {
    code: subject === 'filter' ? 'REPORT_FILTER_REVIEW_REQUIRED' : 'REPORT_JOIN_REVIEW_REQUIRED',
    error: isAuthor ? error.message : `A ${subject} in this report needs review. Ask a super admin to check the report definition.`
  };
}

router.use(authenticateToken);

function reportViewerFields(userId: string) {
  return {
    id: true,
    dashboardId: true,
    name: true,
    description: true,
    assignments: {
      where: { userId },
      select: { userId: true, canExport: true }
    }
  } satisfies Prisma.ReportSelect;
}

function reportJson(value: unknown, fallback = '[]') {
  return value === undefined ? fallback : typeof value === 'string' ? value : JSON.stringify(value);
}

async function validateReportDefinition(report: Parameters<typeof prepareReportRecords>[0], customSql: string | null) {
  if (customSql) await verifyDashboardSql(report.dashboardId, customSql, readReportSqlInputs(report.filtersJson));
  else await prepareReportRecords(report, {});
}

// GET /api/reports - Lists reports
// SUPER_ADMIN gets all reports (optionally filtered by dashboardId)
// ADMIN gets only assigned reports (optionally filtered by dashboardId)
router.get('/', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId } = req.query;
  const isSuper = req.user!.globalRole === GlobalRole.SUPER_ADMIN;

  try {
    const whereClause: Prisma.ReportWhereInput = {};
    
    if (dashboardId) {
      whereClause.dashboardId = dashboardId as string;
    }

    if (!isSuper) {
      const userId = req.user!.id;
      const reports = await prisma.report.findMany({
        where: { ...whereClause, assignments: { some: { userId } } },
        select: reportViewerFields(userId),
        orderBy: { createdAt: 'desc' }
      });
      return res.json(reports);
    }

    const reports = await prisma.report.findMany({
      where: whereClause,
      include: {
        assignments: {
          include: {
            user: {
              select: {
                id: true,
                email: true
              }
            }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.json(reports);
  } catch (error) {
    console.error('Fetch reports error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/reports/suggestions - Suggests reports based on database schema and relations (SUPER_ADMIN only)
router.get('/suggestions', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId } = req.query;

  if (!dashboardId) {
    return res.status(400).json({ error: 'dashboardId is required' });
  }

  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id: dashboardId as string },
      select: { dataSourceId: true }
    });

    if (!dashboard?.dataSourceId) {
      return res.json([]);
    }

    const models = await prisma.schemaModel.findMany({
      where: { dataSourceId: dashboard.dataSourceId, isVisible: true },
      include: { fields: { where: { isVisible: true } } }
    });

    const relations = await prisma.tableRelation.findMany({
      where: { dataSourceId: dashboard.dataSourceId }
    });

    const suggestions: any[] = [];
    let sugId = 1;
    const BAD_DIM_KEYWORDS = ['id', 'uuid', 'hash', 'fingerprint', 'token', 'slug', 'url', 'email', 'phone', 'mobile', 'percentage', 'lat', 'lng'];
    const isCleanDim = (f: { name: string; type: string; semanticRole?: string; isUnique: boolean }) => {
      const ln = f.name.toLowerCase();
      if (f.semanticRole && f.semanticRole !== 'dimension') return false;
      if (f.isUnique) return false;
      if (BAD_DIM_KEYWORDS.some(kw => ln === kw || ln.endsWith(`_${kw}`) || ln.includes(kw))) return false;
      return ['varchar', 'char', 'string', 'enum'].some(t => f.type.toLowerCase().includes(t));
    };

    // Prioritize Relational / Joined Reports first so multi-table DBs surface valuable reports upfront
    for (const rel of relations.slice(0, 25)) {
      const modelA = models.find(m => m.name === rel.fromTable);
      const modelB = models.find(m => m.name === rel.toTable);
      if (!modelA || !modelB) continue;

      const pKeyA = modelA.fields.find(f => f.isPrimaryKey) || modelA.fields[0];
      const nameFieldB =
        modelB.fields.find(f => ['name', 'full_name', 'title', 'email'].some(k => f.name.toLowerCase().includes(k))) ||
        modelB.fields[0];

      if (!pKeyA || !nameFieldB) continue;

      const cols = [
        { table: modelA.name, field: pKeyA.name, alias: `${modelA.displayName} ID`, function: 'NONE' },
        ...modelA.fields
          .filter(f => !f.isPrimaryKey && f.name !== rel.fromColumn && f.semanticRole !== 'text')
          .slice(0, 4)
          .map(f => ({
            table: modelA.name,
            field: f.name,
            alias: f.displayName,
            function: 'NONE'
          })),
        { table: modelB.name, field: nameFieldB.name, alias: `${modelB.displayName} Info`, function: 'NONE' }
      ];

      suggestions.push({
        id: `sug_${sugId++}`,
        name: `${modelA.displayName} with ${modelB.displayName} Info`,
        description: `Joined report linking ${modelA.displayName} with ${modelB.displayName}.`,
        baseTable: modelA.name,
        joins: [{ type: 'LEFT', fromTable: modelA.name, relatedTable: modelB.name, fromColumn: rel.fromColumn, toColumn: rel.toColumn }],
        columns: cols,
        filters: [],
        defaultSortColumn: `${modelA.name}.${pKeyA.name}`,
        defaultSortOrder: 'DESC'
      });
    }

    // Rank metric-rich tables first so large DBs showcase top revenue/activity tables before random metadata tables
    const sortedModels = [...models].sort((a, b) => {
      const aMetric = a.fields.filter(f => f.semanticRole === 'metric' || f.displayFormat === 'currency').length;
      const bMetric = b.fields.filter(f => f.semanticRole === 'metric' || f.displayFormat === 'currency').length;
      return bMetric - aMetric;
    });

    for (const model of sortedModels.slice(0, 20)) {
      const pKey = model.fields.find(f => f.isPrimaryKey) || model.fields[0];
      if (!pKey) continue;

      // 1. Clean Detailed List Report capped to top 10 key columns (avoids 66-col overflow!)
      const keyFields = [
        pKey,
        ...model.fields.filter(f => f.id !== pKey.id && f.semanticRole !== 'text').slice(0, 9)
      ];
      suggestions.push({
        id: `sug_${sugId++}`,
        name: `Recent ${model.displayName} Overview`,
        description: `Key ${keyFields.length} fields from ${model.displayName}.`,
        baseTable: model.name,
        joins: [],
        columns: keyFields.map(f => ({ table: model.name, field: f.name, alias: f.displayName, function: 'NONE' })),
        filters: [],
        defaultSortColumn: `${model.name}.${pKey.name}`,
        defaultSortOrder: 'DESC'
      });

      const dimensionFields = model.fields.filter(isCleanDim);
      const numericFields = model.fields.filter(
        f =>
          f.semanticRole === 'metric' &&
          !f.isPrimaryKey &&
          !f.name.toLowerCase().includes('id')
      );

      // 2. Top clean count summary (max 1 per table)
      if (dimensionFields[0]) {
        const dim = dimensionFields[0];
        suggestions.push({
          id: `sug_${sugId++}`,
          name: `${model.displayName} Count by ${dim.displayName}`,
          description: `Total count of ${model.displayName} grouped by ${dim.displayName}.`,
          baseTable: model.name,
          joins: [],
          columns: [
            { table: model.name, field: dim.name, alias: dim.displayName, function: 'NONE' },
            { table: model.name, field: pKey.name, alias: 'Record Count', function: 'COUNT' }
          ],
          filters: [],
          defaultSortColumn: `${model.name}.${dim.name}`,
          defaultSortOrder: 'ASC'
        });
      }

      // 3. Top numeric SUM summary (max 1 per table)
      if (numericFields[0]) {
        const num = numericFields[0];
        const dim = dimensionFields[0] || model.fields.find(f => f.name.toLowerCase().includes('name')) || pKey;
        suggestions.push({
          id: `sug_${sugId++}`,
          name: `Total ${num.displayName} by ${dim.displayName}`,
          description: `Sum of ${num.displayName} grouped by ${dim.displayName}.`,
          baseTable: model.name,
          joins: [],
          columns: [
            { table: model.name, field: dim.name, alias: dim.displayName, function: 'NONE' },
            { table: model.name, field: num.name, alias: `Total ${num.displayName}`, function: 'SUM' }
          ],
          filters: [],
          defaultSortColumn: `${model.name}.${dim.name}`,
          defaultSortOrder: 'ASC'
        });
      }
    }

    return res.json(suggestions.slice(0, 40));
  } catch (error) {
    console.error('Fetch suggestions error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/reports/:id - Retrieve report configuration
router.get('/:id', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const isSuper = req.user!.globalRole === GlobalRole.SUPER_ADMIN;

  try {
    if (!isSuper) {
      const report = await prisma.report.findUnique({
        where: { id },
        select: reportViewerFields(req.user!.id)
      });
      if (!report) {
        return res.status(404).json({ error: 'Report not found' });
      }
      if (report.assignments.length === 0) {
        return res.status(403).json({ error: 'Forbidden: You do not have access to this report' });
      }
      return res.json(report);
    }

    const report = await prisma.report.findUnique({
      where: { id },
      include: {
        assignments: {
          include: {
            user: {
              select: {
                id: true,
                email: true
              }
            }
          }
        }
      }
    });

    if (!report) {
      return res.status(404).json({ error: 'Report not found' });
    }

    return res.json(report);
  } catch (error) {
    console.error('Fetch report error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/reports/sql-preview - Execute a safe read-only SELECT query preview (SUPER_ADMIN only)
router.post('/sql-preview', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId, sql, page, limit, search, sortBy, sortOrder, sqlParameters = [], sqlTemplateRevisionId } = req.body;
  if (!dashboardId || !sql) {
    return res.status(400).json({ error: 'dashboardId and sql are required' });
  }

  try {
    const result = await executeCustomSqlReport(dashboardId, sql, {
      ...readReportSqlInputs(JSON.stringify({ sqlParameters, sqlTemplateRevisionId })),
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 25,
      search: typeof search === 'string' ? search : undefined,
      sortBy: typeof sortBy === 'string' ? sortBy : undefined,
      sortOrder: sortOrder === 'DESC' ? 'DESC' : 'ASC'
    });
    return res.json(result);
  } catch (error: any) {
    if (sqlReviewResponse(error, 400, true, res)) return;
    return res.status(400).json({ error: error.message || 'Custom SQL query failed' });
  }
});

// POST /api/reports - Create report configuration (SUPER_ADMIN only)
router.post('/', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId, name, description, baseTable, customSql, columnsJson, joinsJson, filtersJson, defaultSortColumn, defaultSortOrder } = req.body;

  if (!dashboardId || !name || (!baseTable && !customSql)) {
    return res.status(400).json({ error: 'dashboardId, name, and either baseTable or customSql are required' });
  }

  try {
    let validatedSql: string | null = null;
    if (customSql && typeof customSql === 'string' && customSql.trim()) {
      validatedSql = assertSafeReadOnlySelectSql(customSql);
    }

    const dashboard = await prisma.dashboard.findUnique({ where: { id: dashboardId } });
    if (!dashboard) {
      return res.status(404).json({ error: 'Dashboard not found' });
    }

    const effectiveBaseTable = validatedSql ? (baseTable || 'custom_sql') : baseTable;
    const definition = {
      dashboardId,
      baseTable: effectiveBaseTable,
      columnsJson: reportJson(columnsJson ?? undefined),
      joinsJson: reportJson(joinsJson ?? undefined),
      filtersJson: reportJson(filtersJson),
      defaultSortColumn,
      defaultSortOrder
    };
    await validateReportDefinition(definition, validatedSql);

    const report = await prisma.report.create({
      data: {
        ...definition,
        name,
        description,
        customSql: validatedSql
      }
    });

    await createAuditLog(
      req.user!.id,
      'CREATE_REPORT',
      `Super admin created report config: ${name} (${validatedSql ? 'Custom SELECT SQL' : `Base Table: ${effectiveBaseTable}`})`,
      req.ip
    );

    return res.status(201).json(report);
  } catch (error: any) {
    if (sqlReviewResponse(error, 422, true, res)) return;
    if (isReportReviewRequired(error)) return res.status(422).json(reportReviewResponse(error, true));
    if (error instanceof ReportSourceUnavailable) {
      return res.status(400).json({ code: 'REPORT_SOURCE_UNAVAILABLE', error: error.message });
    }
    if (error instanceof ReportGrainError || error instanceof CurrencyScopeError) return res.status(422).json({ error: error.message });
    console.error('Create report error:', error);
    return res.status(error.message?.includes('Only') || error.message?.includes('Unsafe') ? 400 : 500).json({
      error: error.message || 'Internal server error'
    });
  }
});

// PUT /api/reports/:id - Update report configuration (SUPER_ADMIN only)
router.put('/:id', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { name, description, baseTable, customSql, columnsJson, joinsJson, filtersJson, defaultSortColumn, defaultSortOrder } = req.body;

  try {
    const report = await prisma.report.findUnique({ where: { id } });
    if (!report) {
      return res.status(404).json({ error: 'Report not found' });
    }

    let nextSql = report.customSql;
    if (customSql !== undefined) {
      nextSql = customSql && typeof customSql === 'string' && customSql.trim()
        ? assertSafeReadOnlySelectSql(customSql)
        : null;
    }

    const definition = {
      baseTable: baseTable !== undefined ? baseTable : report.baseTable,
      columnsJson: reportJson(columnsJson, report.columnsJson),
      joinsJson: reportJson(joinsJson, report.joinsJson),
      filtersJson: reportJson(filtersJson, report.filtersJson),
      defaultSortColumn: defaultSortColumn !== undefined ? defaultSortColumn : report.defaultSortColumn,
      defaultSortOrder: defaultSortOrder !== undefined ? defaultSortOrder : report.defaultSortOrder
    };
    await validateReportDefinition({ ...definition, dashboardId: report.dashboardId }, nextSql);

    const updatedReport = await prisma.report.update({
      where: { id },
      data: {
        ...definition,
        name: name !== undefined ? name : report.name,
        description: description !== undefined ? description : report.description,
        customSql: nextSql
      }
    });

    await createAuditLog(
      req.user!.id,
      'UPDATE_REPORT',
      `Super admin updated report config: ${updatedReport.name}`,
      req.ip
    );

    return res.json(updatedReport);
  } catch (error) {
    if (sqlReviewResponse(error, 422, true, res)) return;
    if (isReportReviewRequired(error)) return res.status(422).json(reportReviewResponse(error, true));
    if (error instanceof ReportSourceUnavailable) {
      return res.status(400).json({ code: 'REPORT_SOURCE_UNAVAILABLE', error: error.message });
    }
    if (error instanceof ReportGrainError || error instanceof CurrencyScopeError) return res.status(422).json({ error: error.message });
    console.error('Update report error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/reports/:id - Delete report configuration (SUPER_ADMIN only)
router.delete('/:id', requireGlobalRole([GlobalRole.SUPER_ADMIN]), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const report = await prisma.report.findUnique({ where: { id } });
    if (!report) {
      return res.status(404).json({ error: 'Report not found' });
    }

    await prisma.report.delete({ where: { id } });

    await createAuditLog(
      req.user!.id,
      'DELETE_REPORT',
      `Super admin deleted report config: ${report.name}`,
      req.ip
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('Delete report error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/reports/:id/query - Execute report query with pagination, search, sort
router.get('/:id/query', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { page, limit, search, sortBy, sortOrder } = req.query;
  const isSuper = req.user!.globalRole === GlobalRole.SUPER_ADMIN;

  try {
    const report = await prisma.report.findUnique({
      where: { id },
      include: {
        assignments: true
      }
    });

    if (!report) {
      return res.status(404).json({ error: 'Report not found' });
    }

    // RBAC check
    if (!isSuper) {
      const assigned = report.assignments.some(a => a.userId === req.user!.id);
      if (!assigned) {
        return res.status(403).json({ error: 'Forbidden: You do not have access to run this report' });
      }
    }

    const { asOf, snapshotFrom } = req.query;
    if ((asOf !== undefined && (typeof asOf !== 'string' || report.customSql)) ||
        (snapshotFrom !== undefined && (typeof snapshotFrom !== 'string' || report.customSql))) {
      return res.status(400).json({ error: 'Provide one start or end date per inventory report date control.' });
    }
    const rowFilters = await getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, report.dashboardId);
    const queryOpts = {
      asOf,
      snapshotFrom,
      page: page ? parseInt(page as string) : undefined,
      limit: limit ? parseInt(limit as string) : undefined,
      search: search as string,
      sortBy: sortBy as string,
      sortOrder: sortOrder as 'ASC' | 'DESC',
      rowFilters
    };

    const results = report.customSql
      ? await executeCustomSqlReport(report.dashboardId, report.customSql, {
        ...queryOpts, ...readReportSqlInputs(report.filtersJson)
      })
      : await getReportRecords(report, queryOpts);

    if (!isSuper && 'joinWarnings' in results && results.joinWarnings?.length) {
      return res.json({ ...results, joinWarnings: ['This report uses a legacy join whose source needs confirmation. Ask a report author to review it.'] });
    }
    return res.json(results);
  } catch (error: any) {
    if (sqlReviewResponse(error, 409, isSuper, res)) return;
    if (isReportReviewRequired(error)) return res.status(409).json(reportReviewResponse(error, isSuper));
    if (error instanceof ReportGrainError || error instanceof CurrencyScopeError) return res.status(422).json({ error: error.message });
    if (error instanceof ReportSourceUnavailable || isMissingMySqlObject(error)) {
      return res.status(409).json(unusableSourceResponse);
    }
    console.error('Report query execution error:', error);
    return res.status(500).json({ error: isSuper ? error.message || 'Failed to execute report query' : 'Failed to execute report query' });
  }
});

// GET /api/reports/:id/export - Export report to CSV
router.get('/:id/export', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const { search, sortBy, sortOrder } = req.query;
  const isSuper = req.user!.globalRole === GlobalRole.SUPER_ADMIN;

  try {
    const report = await prisma.report.findUnique({
      where: { id },
      include: {
        assignments: true
      }
    });

    if (!report) {
      return res.status(404).json({ error: 'Report not found' });
    }

    // RBAC check
    if (!isSuper) {
      const assignment = report.assignments.find(a => a.userId === req.user!.id);
      if (!assignment) {
        return res.status(403).json({ error: 'Forbidden: You do not have access to this report' });
      }
      if (!assignment.canExport) {
        return res.status(403).json({ error: 'Forbidden: You do not have permission to export this report' });
      }
    }

    const { asOf, snapshotFrom } = req.query;
    if ((asOf !== undefined && (typeof asOf !== 'string' || report.customSql)) ||
        (snapshotFrom !== undefined && (typeof snapshotFrom !== 'string' || report.customSql))) {
      return res.status(400).json({ error: 'Provide one start or end date per inventory report date control.' });
    }
    const rowFilters = await getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, report.dashboardId);
    const exportOpts = {
      asOf,
      snapshotFrom,
      search: search as string,
      sortBy: sortBy as string,
      sortOrder: sortOrder as 'ASC' | 'DESC',
      rowFilters
    };
    const query = report.customSql
      ? await prepareCustomSqlReport(report.dashboardId, report.customSql, {
        ...exportOpts, ...readReportSqlInputs(report.filtersJson)
      })
      : await prepareReportRecords(report, exportOpts);
    if (!query?.columns.length) {
      return res.status(400).json({ error: 'No columns available to export' });
    }
    if ('joinWarnings' in query && query.joinWarnings?.length) {
      res.set('X-DashMint-Join-Warnings', String(query.joinWarnings.length));
    }
    const filename = `${report.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}_export.csv`;
    await sendCsv(res, query, filename, rowCount => createAuditLog(
      req.user!.id,
      'EXPORT_CSV',
      `User ${req.user!.email} exported ${rowCount} records from custom report '${report.name}'`,
      req.ip
    ));
  } catch (error: any) {
    if (sqlReviewResponse(error, 409, req.user?.globalRole === GlobalRole.SUPER_ADMIN, res)) return;
    if (isReportReviewRequired(error)) {
      return res.status(409).json(reportReviewResponse(error, req.user?.globalRole === GlobalRole.SUPER_ADMIN));
    }
    if (error instanceof ReportGrainError || error instanceof CurrencyScopeError) return res.status(422).json({ error: error.message });
    if (error instanceof ReportSourceUnavailable || isMissingMySqlObject(error)) {
      return res.status(409).json(unusableSourceResponse);
    }
    console.error('Report export error:', error);
    return res.status(500).json({ error: error.message || 'Failed to export report' });
  }
});

export default router;
