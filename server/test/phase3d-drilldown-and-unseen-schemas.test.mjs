import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import prisma from '../dist/lib/prisma.js';
import { readDashboardPermissions } from '../dist/middleware/auth.js';
import { applyDrillPath, buildDrillThroughDetailConfig, periodLabelToDateBounds, SavedWidgetError } from '../dist/services/savedWidgets.js';
import { buildDeterministicSemanticProposal, validateSemanticProposal } from '../dist/services/semanticUnderstander.js';
import { buildDeterministicRecommendations } from '../dist/services/recommendationEngine.js';

test('periodLabelToDateBounds & applyDrillPath handle calendar and April fiscal drill-down accurately', () => {
  assert.deepEqual(periodLabelToDateBounds('2026'), { from: '2026-01-01', to: '2026-12-31' });
  assert.deepEqual(periodLabelToDateBounds('2026-Q2'), { from: '2026-04-01', to: '2026-06-30' });
  assert.deepEqual(periodLabelToDateBounds('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(periodLabelToDateBounds('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(periodLabelToDateBounds('FY2026-Q1', 4), { from: '2026-04-01', to: '2026-06-30' });
  assert.deepEqual(periodLabelToDateBounds('FY2026-Q4', 4), { from: '2027-01-01', to: '2027-03-31' });
  assert.deepEqual(periodLabelToDateBounds('FY2026', 4), { from: '2026-04-01', to: '2027-03-31' });

  const timeConfig = {
    baseTable: 'orders',
    dimensions: [{ key: 'period', table: 'orders', field: 'created_at', label: 'Order Date', timeGrain: 'year', fiscalStartMonth: 4 }],
    metrics: [{ key: 'rev', table: 'orders', field: 'amount', function: 'SUM' }],
    filters: []
  };

  const drilledQuarter = applyDrillPath(timeConfig, [{ value: 'FY2026' }]);
  assert.equal(drilledQuarter.dimensions?.[0].timeGrain, 'quarter');
  assert.deepEqual(drilledQuarter.filters?.[0], {
    table: 'orders',
    field: 'created_at',
    operator: 'between',
    value: '2026-04-01',
    valueTo: '2027-03-31'
  });

  const drilledDay = applyDrillPath(timeConfig, [{ value: 'FY2026' }, { value: 'FY2026-Q1' }, { value: '2026-05' }]);
  assert.equal(drilledDay.dimensions?.[0].timeGrain, 'day');
  assert.equal(drilledDay.filters?.length, 3);
});

test('applyDrillPath traverses semantic drillHierarchy safely and rejects exceeding max depth', () => {
  const hierarchyConfig = {
    baseTable: 'orders',
    joins: [{ type: 'LEFT', fromTable: 'orders', fromColumn: 'partner_id', relatedTable: 'partners', toColumn: 'id' }],
    dimensions: [{ key: 'group_key', table: 'partners', field: 'title', label: 'Partner', timeGrain: 'none' }],
    metrics: [{ key: 'metric_val', table: 'orders', field: 'paid_order_amount', function: 'SUM' }],
    filters: [],
    drillHierarchy: [
      { table: 'partners', field: 'title', label: 'Partner' },
      { table: 'orders', field: 'status', label: 'Order Status' }
    ]
  };

  const level1 = applyDrillPath(hierarchyConfig, [{ value: 'Simplilearn' }]);
  assert.equal(level1.dimensions?.[0].table, 'orders');
  assert.equal(level1.dimensions?.[0].field, 'status');
  assert.deepEqual(level1.filters?.[0], {
    table: 'partners',
    field: 'title',
    operator: 'equals',
    value: 'Simplilearn'
  });

  assert.throws(
    () => applyDrillPath(hierarchyConfig, [{ value: 'Simplilearn' }, { value: 'PAID' }]),
    SavedWidgetError
  );
});

test('Governed drill-through excludes hidden PII fields and enforces separate detail permission', async (t) => {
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

  assert.equal(readDashboardPermissions(JSON.stringify({ read: true, export: false, detail: false }))?.detail, false);
  assert.equal(readDashboardPermissions(JSON.stringify({ read: true, export: false, detail: true }))?.detail, true);

  const ds = await prisma.dataSource.create({
    data: {
      name: `DrillThrough Test ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `drill_${suffix}`,
      models: {
        create: {
          name: 'tickets',
          displayName: 'Tickets',
          isVisible: true,
          fields: {
            create: [
              { name: 'id', displayName: 'ID', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
              { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
              { name: 'customer_email', displayName: 'Customer Email', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: false, semanticRole: 'dimension', displayFormat: 'default' },
              { name: 'created_at', displayName: 'Created At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
            ]
          }
        }
      }
    }
  });
  dataSourceId = ds.id;
  const dash = await prisma.dashboard.create({ data: { name: `Drill Dash ${suffix}`, dataSourceId } });
  dashboardId = dash.id;

  const detailConfig = await buildDrillThroughDetailConfig(
    dashboardId,
    {
      baseTable: 'tickets',
      dimensions: [{ key: 'group_key', table: 'tickets', field: 'status', label: 'Status', timeGrain: 'none' }],
      metrics: [{ key: 'cnt', table: 'tickets', field: 'id', function: 'COUNT' }],
      filters: []
    },
    'OPEN'
  );

  assert.equal(detailConfig.dimensions?.some(d => d.field === 'customer_email'), false, 'Hidden PII field must never appear in drill-through');
  assert.ok(detailConfig.dimensions?.some(d => d.field === 'status'));
  assert.deepEqual(detailConfig.filters, [{ table: 'tickets', field: 'status', operator: 'equals', value: 'OPEN' }]);
});

test('Unseen-schema validation verifies semantic understanding and non-monetary/monetary relevance across 5 domains', () => {
  const schemas = [
    {
      expectedDomain: 'finance',
      currencySymbol: 'USD',
      expectCurrency: true,
      models: [
        {
          name: 'invoices',
          displayName: 'Invoices',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'refunds_total', displayName: 'Refunds Total', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
            { name: 'net_amount', displayName: 'Net Amount', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
            { name: 'currency', displayName: 'Currency', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
            { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
            { name: 'issued_at', displayName: 'Issued At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
          ]
        },
        {
          name: 'settlement_batches',
          displayName: 'Settlement Batches',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'settlement_code', displayName: 'Settlement Code', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
          ]
        }
      ],
      relations: []
    },
    {
      expectedDomain: 'inventory',
      currencySymbol: '$',
      expectCurrency: false,
      models: [
        {
          name: 'warehouses',
          displayName: 'Warehouses',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'name', displayName: 'Name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
          ]
        },
        {
          name: 'stock_movements',
          displayName: 'Stock Movements',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'warehouse_id', displayName: 'Warehouse Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'sku_code', displayName: 'Sku Code', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
            { name: 'quantity', displayName: 'Quantity', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'number' },
            { name: 'recorded_at', displayName: 'Recorded At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
          ]
        }
      ],
      relations: [{ fromTable: 'stock_movements', fromColumn: 'warehouse_id', toTable: 'warehouses', toColumn: 'id' }]
    },
    {
      expectedDomain: 'rental',
      currencySymbol: 'INR',
      expectCurrency: true,
      models: [
        {
          name: 'units',
          displayName: 'Units',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'title', displayName: 'Title', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
          ]
        },
        {
          name: 'bookings',
          displayName: 'Bookings',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'unit_id', displayName: 'Unit Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'stay_nights', displayName: 'Stay Nights', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'number' },
            { name: 'rental_amount', displayName: 'Rental Amount', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
            { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
            { name: 'checkin_at', displayName: 'Checkin At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
          ]
        }
      ],
      relations: [{ fromTable: 'bookings', fromColumn: 'unit_id', toTable: 'units', toColumn: 'id' }]
    },
    {
      expectedDomain: 'saas',
      currencySymbol: '$',
      expectCurrency: true,
      models: [
        {
          name: 'plans',
          displayName: 'Plans',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'name', displayName: 'Name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
          ]
        },
        {
          name: 'subscriptions',
          displayName: 'Subscriptions',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'plan_id', displayName: 'Plan Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'mrr_amount', displayName: 'Mrr Amount', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
            { name: 'seat_count', displayName: 'Seat Count', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'number' },
            { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
            { name: 'started_at', displayName: 'Started At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
          ]
        }
      ],
      relations: [{ fromTable: 'subscriptions', fromColumn: 'plan_id', toTable: 'plans', toColumn: 'id' }]
    },
    {
      expectedDomain: 'general',
      currencySymbol: 'INR',
      expectCurrency: false,
      models: [
        {
          name: 'ticket_queues',
          displayName: 'Ticket Queues',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'name', displayName: 'Name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
          ]
        },
        {
          name: 'support_tickets',
          displayName: 'Support Tickets',
          isVisible: true,
          fields: [
            { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'queue_id', displayName: 'Queue Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
            { name: 'reopen_count', displayName: 'Reopen Count', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'number' },
            { name: 'priority', displayName: 'Priority', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
            { name: 'opened_at', displayName: 'Opened At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
          ]
        }
      ],
      relations: [{ fromTable: 'support_tickets', fromColumn: 'queue_id', toTable: 'ticket_queues', toColumn: 'id' }]
    }
  ];

  for (const s of schemas) {
    const proposal = buildDeterministicSemanticProposal(s.models, s.relations, s.currencySymbol, new Map());
    assert.equal(proposal.domain, s.expectedDomain);
    const { validated, rejectedCount } = validateSemanticProposal(proposal, s.models, s.relations, s.currencySymbol);
    assert.equal(rejectedCount, 0);
    assert.ok(validated.measures.length >= 1);

    const recs = buildDeterministicRecommendations({
      models: s.models,
      relations: s.relations,
      currencySymbol: s.currencySymbol,
      rowCounts: new Map(),
      domain: validated.domain,
      domainConfidence: validated.confidence,
      fiscalStartMonth: 4,
      approvedRevisions: [],
      reviewedDrafts: [],
      semanticDimensions: []
    });

    if (!s.expectCurrency) {
      assert.equal(
        recs.items.some(item => item.spec.kind === 'kpi' && item.spec.visualConfig?.format === 'currency'),
        false,
        `Non-monetary schema (${s.expectedDomain}) must never format KPIs as currency`
      );
    }

    if (s.relations.length > 0) {
      const drillChart = recs.items.find(item => item.spec.kind === 'chart' && (item.spec.queryConfig.drillHierarchy?.length ?? 0) > 1);
      assert.ok(drillChart, `Schema ${s.expectedDomain} with relations should propose a drill-down hierarchy chart`);
    }
  }
});
