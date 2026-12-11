import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import prisma from '../dist/lib/prisma.js';
import {
  buildDeterministicRecommendations,
  generateDraftFromRecommendations,
  generateRecommendations,
  publishDraftDashboard,
  updateRecommendationItem
} from '../dist/services/recommendationEngine.js';
import { loadSavedWidgetPage } from '../dist/services/savedWidgets.js';

test('buildDeterministicRecommendations switches to generic exploration when domain confidence is low and skips sparse dimensions', () => {
  const models = [
    {
      name: 'records',
      displayName: 'Records',
      isVisible: true,
      fields: [
        { name: 'id', displayName: 'ID', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
        { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'sparse_notes', displayName: 'Sparse Notes', type: 'varchar', isPrimaryKey: false, isNullable: true, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'amount', displayName: 'Amount', type: 'decimal', isPrimaryKey: false, isNullable: true, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
        { name: 'created_at', displayName: 'Created At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
      ]
    }
  ];

  const exploration = buildDeterministicRecommendations({
    models,
    relations: [],
    currencySymbol: 'USD',
    rowCounts: new Map([['records', 120]]),
    domain: 'general',
    domainConfidence: 0.45,
    fiscalStartMonth: 1,
    approvedRevisions: [],
    reviewedDrafts: [],
    semanticDimensions: []
  });

  assert.equal(exploration.isExplorationMode, true);
  assert.ok(exploration.items.some(i => i.source === 'exploration' && i.pageName === 'Schema Exploration'));
  // In low-confidence exploration mode, currency SUM assumptions are avoided
  assert.equal(exploration.items.some(i => i.kind === 'kpi' && i.spec.kind === 'kpi' && i.spec.visualConfig?.format === 'currency'), false);

  const highConfidence = buildDeterministicRecommendations({
    models,
    relations: [],
    currencySymbol: 'USD',
    rowCounts: new Map([['records', 120]]),
    qualitySummary: {
      dataSourceId: 'ds-1',
      database: 'db',
      scannedAt: new Date().toISOString(),
      cached: false,
      tableCount: 1,
      profiledTableCount: 1,
      relationCheckCount: 0,
      findings: [],
      orphanRelations: [],
      tables: [{
        name: 'records',
        displayName: 'Records',
        totalRows: 120,
        activeRows: 120,
        softDeletedRows: 0,
        softDeleteField: null,
        freshnessAt: null,
        highNullColumns: [{ field: 'sparse_notes', label: 'Sparse Notes', nullPercent: 85 }],
        zeroDateColumns: [],
        statusBreakdown: []
      }]
    },
    domain: 'ecommerce',
    domainConfidence: 0.9,
    fiscalStartMonth: 4,
    approvedRevisions: [],
    reviewedDrafts: [],
    semanticDimensions: []
  });

  assert.equal(highConfidence.isExplorationMode, false);
  const reportRec = highConfidence.items.find(i => i.kind === 'report');
  assert.ok(reportRec && reportRec.spec.kind === 'report');
  assert.equal(reportRec.spec.report.columnsJson.some(c => c.field === 'sparse_notes'), false);
});

test('Recommendation generation, edit, draft separation, viewer isolation, and publish lifecycle work end-to-end', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  let dataSourceId;
  let dashboardId;

  t.after(async () => {
    try {
      if (dashboardId) await prisma.dashboard.delete({ where: { id: dashboardId } }).catch(() => {});
      if (dataSourceId) await prisma.dataSource.delete({ where: { id: dataSourceId } }).catch(() => {});
    } finally {
      await prisma.$disconnect();
    }
  });

  const ds = await prisma.dataSource.create({
    data: {
      name: `Phase3C Test ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `phase3c_${suffix}`,
      currencySymbol: 'INR',
      models: {
        create: {
          name: 'orders',
          displayName: 'Orders',
          isVisible: true,
          fields: {
            create: [
              { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
              { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
              { name: 'amount', displayName: 'Amount', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
              { name: 'created_at', displayName: 'Created At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
            ]
          }
        }
      }
    }
  });
  dataSourceId = ds.id;

  const dash = await prisma.dashboard.create({
    data: {
      name: `Phase3C Dash ${suffix}`,
      dataSourceId,
      pages: {
        create: {
          name: 'Existing Live Page',
          sortOrder: 0,
          isPublished: true,
          slicersJson: '[]',
          widgets: {
            create: {
              title: 'Live KPI',
              type: 'kpi',
              layoutJson: '{"colSpan":4,"order":0}',
              queryConfigJson: '{"baseTable":"orders","metrics":[{"key":"c","table":"orders","field":"id","function":"COUNT"}]}',
              visualConfigJson: '{"format":"number"}'
            }
          }
        }
      }
    }
  });
  dashboardId = dash.id;

  const superUser = await prisma.user.findFirst({ where: { globalRole: 'SUPER_ADMIN' } });
  const actorId = superUser?.id || 'test-actor';

  const gen = await generateRecommendations(dashboardId, { useAi: false });
  assert.ok(gen.recommendations.length >= 3);

  const firstWidgetRec = gen.recommendations.find(r => r.kind === 'kpi' || r.kind === 'chart');
  assert.ok(firstWidgetRec);

  const updated = await updateRecommendationItem(dashboardId, firstWidgetRec.id, actorId, {
    status: 'accepted',
    title: 'Accepted KPI Volume'
  });
  assert.equal(updated.status, 'accepted');
  assert.equal(updated.title, 'Accepted KPI Volume');

  const draftRes = await generateDraftFromRecommendations(dashboardId, actorId);
  assert.equal(draftRes.pagesCreated, 1);

  const draftPage = await prisma.dashboardPage.findFirst({
    where: { dashboardId, isPublished: false }
  });
  assert.ok(draftPage);

  // Viewers (includeDrafts=false) must NOT be able to load unpublished draft pages
  await assert.rejects(
    loadSavedWidgetPage(dashboardId, draftPage.id, false),
    /Dashboard page not found/i
  );

  // Super Admin (includeDrafts=true) CAN preview draft page
  const previewLoaded = await loadSavedWidgetPage(dashboardId, draftPage.id, true);
  assert.equal(previewLoaded.widgets.size, 1);

  // Publish draft -> snapshots Existing Live Page to DashboardRevision and promotes draftPage
  const pub = await publishDraftDashboard(dashboardId, actorId, { replacePublished: true });
  assert.equal(pub.pagesPublished, 1);
  assert.ok(pub.revisionId);

  const liveLoaded = await loadSavedWidgetPage(dashboardId, draftPage.id, false);
  assert.equal(liveLoaded.widgets.size, 1);
});
