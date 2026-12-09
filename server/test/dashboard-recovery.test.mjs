import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import prisma from '../dist/lib/prisma.js';
import {
  generateAutoDashboard,
  listDashboardRevisions,
  restoreDashboardRevision
} from '../dist/services/autoDashboard.js';

test('auto-generate snapshots existing pages and restore recovers customized layouts', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  let dataSourceId;
  let dashboardId;

  t.after(async () => {
    try {
      if (dashboardId) {
        await prisma.dashboard.delete({ where: { id: dashboardId } }).catch(() => {});
      }
      if (dataSourceId) {
        await prisma.dataSource.delete({ where: { id: dataSourceId } }).catch(() => {});
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  const ds = await prisma.dataSource.create({
    data: {
      name: `Recovery Test Source ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'root',
      password: '',
      database: `recovery_test_${suffix}`,
      models: {
        create: {
          name: 'orders',
          displayName: 'Orders',
          isVisible: true,
          fields: {
            create: [
              { name: 'id', displayName: 'ID', type: 'int', isPrimaryKey: true, semanticRole: 'id' },
              { name: 'amount', displayName: 'Amount', type: 'decimal', semanticRole: 'metric', displayFormat: 'currency' },
              { name: 'status', displayName: 'Status', type: 'varchar', semanticRole: 'dimension' },
              { name: 'created_at', displayName: 'Created At', type: 'datetime', semanticRole: 'date' }
            ]
          }
        }
      }
    }
  });
  dataSourceId = ds.id;

  const dashboard = await prisma.dashboard.create({
    data: {
      name: `Recovery Test Dashboard ${suffix}`,
      dataSourceId
    }
  });
  dashboardId = dashboard.id;

  const superUser = await prisma.user.findFirst({ where: { globalRole: 'SUPER_ADMIN' } });
  const actorId = superUser?.id || 'test-actor';

  // Seed a customized page & widget
  const originalPage = await prisma.dashboardPage.create({
    data: {
      dashboardId,
      name: 'Custom Executive View',
      sortOrder: 0,
      slicersJson: '[]',
      widgets: {
        create: {
          title: 'Handcrafted Revenue KPI',
          type: 'kpi',
          layoutJson: '{"colSpan":4,"order":0}',
          queryConfigJson: '{"baseTable":"orders","metrics":[{"key":"total","table":"orders","field":"amount","function":"SUM"}]}',
          visualConfigJson: '{"format":"currency"}'
        }
      }
    },
    include: { widgets: true }
  });

  // Regenerate with replaceExisting: true -> should save a revision of Custom Executive View
  const generated = await generateAutoDashboard(dashboardId, actorId, { replaceExisting: true });
  assert.ok(generated.revisionId, 'expected revisionId when replacing existing pages');
  assert.ok(generated.pagesCreated >= 1);

  const revisionsAfterRegen = await listDashboardRevisions(dashboardId);
  assert.equal(revisionsAfterRegen.length, 1);
  assert.equal(revisionsAfterRegen[0].id, generated.revisionId);
  assert.equal(revisionsAfterRegen[0].reason, 'before-regenerate');
  assert.equal(revisionsAfterRegen[0].pageCount, 1);
  assert.equal(revisionsAfterRegen[0].widgetCount, 1);

  const pagesAfterRegen = await prisma.dashboardPage.findMany({
    where: { dashboardId },
    include: { widgets: true }
  });
  assert.equal(pagesAfterRegen.some(p => p.name === 'Custom Executive View'), false);

  // Restore the saved revision -> custom page and widget return, and a before-restore backup is saved
  const restored = await restoreDashboardRevision(dashboardId, generated.revisionId, actorId);
  assert.equal(restored.pagesRestored, 1);
  assert.equal(restored.widgetsRestored, 1);
  assert.ok(restored.backupRevisionId);

  const pagesAfterRestore = await prisma.dashboardPage.findMany({
    where: { dashboardId },
    include: { widgets: true }
  });
  assert.equal(pagesAfterRestore.length, 1);
  assert.equal(pagesAfterRestore[0].name, 'Custom Executive View');
  assert.equal(pagesAfterRestore[0].id, originalPage.id);
  assert.equal(pagesAfterRestore[0].widgets[0].title, 'Handcrafted Revenue KPI');
  assert.equal(pagesAfterRestore[0].widgets[0].id, originalPage.widgets[0].id);
  assert.equal(pagesAfterRestore[0].widgets[0].layoutJson, originalPage.widgets[0].layoutJson);
  assert.equal(pagesAfterRestore[0].widgets[0].queryConfigJson, originalPage.widgets[0].queryConfigJson);
});
