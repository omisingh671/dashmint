import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import prisma from '../dist/lib/prisma.js';
import { classifyFieldSemantics, isNoiseTable } from '../dist/services/introspect.js';
import { generateAutoDashboard } from '../dist/services/autoDashboard.js';

test('classifyFieldSemantics separates counters/sequences from monetary fields', () => {
  assert.deepEqual(classifyFieldSemantics('totalCount', 'int', false), {
    semanticRole: 'metric',
    displayFormat: 'number'
  });
  assert.deepEqual(classifyFieldSemantics('total_items', 'int', false), {
    semanticRole: 'metric',
    displayFormat: 'number'
  });
  assert.deepEqual(classifyFieldSemantics('certificateSequence', 'int', false), {
    semanticRole: 'metric',
    displayFormat: 'number'
  });
  assert.deepEqual(classifyFieldSemantics('completion_rate', 'decimal', false), {
    semanticRole: 'metric',
    displayFormat: 'percent'
  });
  assert.deepEqual(classifyFieldSemantics('heart_rate', 'int', false), {
    semanticRole: 'metric',
    displayFormat: 'number'
  });
  assert.deepEqual(classifyFieldSemantics('minor_version', 'int', false), {
    semanticRole: 'metric',
    displayFormat: 'number'
  });

  // Real monetary fields remain currency
  assert.deepEqual(classifyFieldSemantics('totalAmount', 'decimal', false), {
    semanticRole: 'metric',
    displayFormat: 'currency'
  });
  assert.deepEqual(classifyFieldSemantics('grand_total', 'decimal', false), {
    semanticRole: 'metric',
    displayFormat: 'currency'
  });
  assert.deepEqual(classifyFieldSemantics('hourly_rate', 'decimal', false), {
    semanticRole: 'metric',
    displayFormat: 'currency'
  });

  // Noise tables catch camelCase auth/migration tables
  assert.equal(isNoiseTable('passwordresettoken'), true);
  assert.equal(isNoiseTable('refreshtoken'), true);
  assert.equal(isNoiseTable('batch'), false);
});

test('auto-generate excludes soft-deleted rows, skips audit log pages, and formats counts as number', async (t) => {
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
      name: `Cert Portal ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `cert_portal_${suffix}`,
      currencySymbol: 'INR',
      models: {
        create: [
          {
            name: 'batch',
            displayName: 'Batch',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'varchar', isPrimaryKey: true, semanticRole: 'id' },
                { name: 'name', displayName: 'Name', type: 'varchar', semanticRole: 'dimension' },
                { name: 'status', displayName: 'Status', type: 'enum', semanticRole: 'dimension' },
                { name: 'totalCount', displayName: 'Total Count', type: 'int', semanticRole: 'metric', displayFormat: 'number' },
                { name: 'certificateSequence', displayName: 'Certificate Sequence', type: 'int', semanticRole: 'metric', displayFormat: 'number' },
                { name: 'createdAt', displayName: 'Created At', type: 'datetime', semanticRole: 'date' },
                { name: 'deletedAt', displayName: 'Deleted At', type: 'datetime', semanticRole: 'date' }
              ]
            }
          },
          {
            name: 'certificate',
            displayName: 'Certificate',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'varchar', isPrimaryKey: true, semanticRole: 'id' },
                { name: 'batchId', displayName: 'Batch Id', type: 'varchar', semanticRole: 'id' },
                { name: 'status', displayName: 'Status', type: 'enum', semanticRole: 'dimension' },
                { name: 'version', displayName: 'Version', type: 'int', semanticRole: 'metric', displayFormat: 'number' },
                { name: 'issuedAt', displayName: 'Issued At', type: 'datetime', semanticRole: 'date' },
                { name: 'deletedAt', displayName: 'Deleted At', type: 'datetime', semanticRole: 'date' }
              ]
            }
          },
          {
            name: 'batchpdfauditlog',
            displayName: 'Batchpdfauditlog',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'varchar', isPrimaryKey: true, semanticRole: 'id' },
                { name: 'action', displayName: 'Action', type: 'enum', semanticRole: 'dimension' },
                { name: 'createdAt', displayName: 'Created At', type: 'datetime', semanticRole: 'date' }
              ]
            }
          },
          {
            name: 'template',
            displayName: 'Template',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'varchar', isPrimaryKey: true, semanticRole: 'id' },
                { name: 'name', displayName: 'Name', type: 'varchar', semanticRole: 'dimension' }
              ]
            }
          }
        ]
      }
    }
  });
  dataSourceId = ds.id;

  const dashboard = await prisma.dashboard.create({
    data: { name: `Cert Portal Dash ${suffix}`, dataSourceId }
  });
  dashboardId = dashboard.id;

  const superUser = await prisma.user.findFirst({ where: { globalRole: 'SUPER_ADMIN' } });
  const actorId = superUser?.id || 'test-actor';

  const preview = await generateAutoDashboard(dashboardId, actorId, { previewOnly: true });
  assert.equal(preview.domain, 'credentials');
  assert.equal(preview.pages.some(p => /auditlog/i.test(p.name)), false);
  assert.ok(preview.pages[0].reasons?.some(r => /deletedAt/i.test(r)));

  const created = await generateAutoDashboard(dashboardId, actorId, {
    replaceExisting: true,
    proposalId: preview.proposalId
  });
  assert.ok(created.pagesCreated >= 1);

  const overview = created.pages[0];
  const totalCountWidget = overview.widgets.find(w => w.title === 'Total Count');
  assert.ok(totalCountWidget, 'expected Total Count widget');
  const visual = JSON.parse(totalCountWidget.visualConfigJson);
  assert.equal(visual.format, 'number');
  assert.equal(visual.currencySymbol, undefined);

  const queryCfg = JSON.parse(totalCountWidget.queryConfigJson);
  assert.ok(
    queryCfg.filters?.some(f => f.field === 'deletedAt' && f.operator === 'isNull'),
    'expected soft-delete filter deletedAt isNull'
  );
});
