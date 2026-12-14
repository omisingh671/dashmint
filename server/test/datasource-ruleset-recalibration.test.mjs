import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mysql from 'mysql2/promise';
import prisma from '../dist/lib/prisma.js';
import { encrypt } from '../dist/lib/crypto.js';
import { detectDataSourceSchemaDrift, isSensitiveField } from '../dist/services/introspect.js';
import { executeWidgetQuery, previewWidgetSql } from '../dist/services/biQuery.js';
import { dbPoolManager } from '../dist/services/query.js';
import { parseRulesetFromText, resolveRulesetForQuery, RulesetGrainError } from '../dist/services/dataSourceRuleset.js';
import {
  recalibrateDashboard,
  recalibrateDataSourceDashboards,
  saveDataSourceRuleset,
  suggestRulesetForSource
} from '../dist/services/recalibrateService.js';
import {
  applyMeasuresAssistantPlan,
  proposeMeasuresAndRulesetPlan
} from '../dist/services/measuresAssistant.js';
import { resetLlmClientState } from '../dist/services/llmClient.js';
import { generateAutoDashboard } from '../dist/services/autoDashboard.js';
import { editWidgetLocally } from '../dist/services/aiPrompt.js';

const PROD_STYLE_CONFIG = `
HIDDEN_COLUMNS=password,token,secret,otp,hash,salt,pin

DB_CONTEXT_PRODUCTS = os.getenv("DB_CONTEXT_PRODUCTS", """
TABLE DESCRIPTIONS:
- frontend_products: The main course/product table.
  FILTER: Always add WHERE frontend_products.is_disabled = 0 to exclude disabled/inactive products.
- product_variations: The different modes/delivery options for a course.
  KEY COLUMN: mode — display name of the variation.
  status — 'ACTIVE' or 'INACTIVE'. Both status and is_deleted are checked together.
- product_variations_pricing: The FULL PAYMENT (one-time) price for a variation.
  KEY COLUMNS:
    final_price — the amount user pays for full payment (includes tax). ALWAYS use this, never use price.
    user_type — WHO this price is for: 'All', 'Student', 'Professional', or 'Faculty'.
- tags: Stores program type categories.
  FILTER: Always add WHERE tags.deleted_at IS NULL to exclude deleted tags.
    FDP / Faculty Development Program          → tags.name = 'FDP'
    PDP / Professional Development Program     → tags.name = 'PDP'
- product_tags: Maps tags to frontend_products.
  FILTER: Always add WHERE product_tags.deleted_at IS NULL to exclude deleted mappings.
- product_payment_pricing: Alternative payment plan options.
  FILTER: Always WHERE product_payment_pricing.is_deleted = 0
""")

DB_CONTEXT_ORDERS = os.getenv("DB_CONTEXT_ORDERS", """
- order_items: Line items for each order.
  Always use frontend_products.name as the course name (more reliable than order_items.course_name).
  NOTE: frontend_products.is_disabled filter does NOT apply here — show all ordered courses even if now disabled.
- emi_payments:
  Filter: WHERE emi_payments.is_disabled = 0.
- emi_installments:
  Filter: WHERE emi_installments.is_disabled = 0.
""")
`;

const SAMPLE_MODELS = [
  {
    name: 'frontend_products',
    displayName: 'Frontend Products',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'name', type: 'varchar' },
      { name: 'is_disabled', type: 'tinyint' },
      { name: 'url', type: 'varchar' }
    ]
  },
  {
    name: 'product_variations',
    displayName: 'Product Variations',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'product_id', type: 'int' },
      { name: 'mode', type: 'varchar' },
      { name: 'status', type: 'enum' },
      { name: 'is_deleted', type: 'tinyint' }
    ]
  },
  {
    name: 'product_variations_pricing',
    displayName: 'Product Variations Pricing',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'variation_id', type: 'int' },
      { name: 'price', type: 'decimal' },
      { name: 'final_price', type: 'decimal' },
      { name: 'user_type', type: 'varchar' }
    ]
  },
  {
    name: 'product_payment_pricing',
    displayName: 'Product Payment Pricing',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'product_variations_pricing_id', type: 'int' },
      { name: 'payment_type', type: 'varchar' },
      { name: 'is_deleted', type: 'tinyint' }
    ]
  },
  {
    name: 'tags',
    displayName: 'Tags',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'name', type: 'varchar' },
      { name: 'deleted_at', type: 'datetime' }
    ]
  },
  {
    name: 'product_tags',
    displayName: 'Product Tags',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'product_id', type: 'int' },
      { name: 'tag_id', type: 'int' },
      { name: 'deleted_at', type: 'datetime' }
    ]
  },
  {
    name: 'order_items',
    displayName: 'Order Items',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'order_id', type: 'int' },
      { name: 'product_id', type: 'int' },
      { name: 'course_name', type: 'varchar' }
    ]
  },
  {
    name: 'emi_payments',
    displayName: 'EMI Payments',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'order_id', type: 'int' },
      { name: 'is_disabled', type: 'tinyint' }
    ]
  },
  {
    name: 'emi_installments',
    displayName: 'EMI Installments',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'order_id', type: 'int' },
      { name: 'is_disabled', type: 'tinyint' }
    ]
  },
  {
    name: 'users',
    displayName: 'Users',
    fields: [
      { name: 'id', type: 'int', isPrimaryKey: true },
      { name: 'otp', type: 'varchar' },
      { name: 'salt', type: 'varchar' },
      { name: 'pin', type: 'varchar' },
      { name: 'hash', type: 'varchar' }
    ]
  }
];

test('isSensitiveField catches otp, salt, pin, and hash from HIDDEN_COLUMNS', () => {
  assert.equal(isSensitiveField('otp'), true);
  assert.equal(isSensitiveField('salt'), true);
  assert.equal(isSensitiveField('pin'), true);
  assert.equal(isSensitiveField('hash'), true);
  assert.equal(isSensitiveField('final_price'), false);
});

test('parseRulesetFromText extracts active filters, exemptions, canonical columns, hidden columns, and tag mappings', () => {
  const parsed = parseRulesetFromText(PROD_STYLE_CONFIG, SAMPLE_MODELS);

  const hasFilter = (t, f, op, val) =>
    parsed.ruleset.activeFilters.some(r => r.table === t && r.field === f && r.operator === op && (val === undefined || r.value === val));

  assert.ok(hasFilter('frontend_products', 'is_disabled', 'equals', 0));
  const fpRule = parsed.ruleset.activeFilters.find(r => r.table === 'frontend_products' && r.field === 'is_disabled');
  assert.ok(fpRule?.exemptWhenJoinedFrom?.includes('order_items'));

  assert.ok(hasFilter('product_variations', 'status', 'equals', 'ACTIVE'));
  assert.ok(hasFilter('product_variations', 'is_deleted', 'equals', 0));
  assert.ok(hasFilter('tags', 'deleted_at', 'isNull'));
  assert.ok(hasFilter('product_tags', 'deleted_at', 'isNull'));
  assert.ok(hasFilter('product_payment_pricing', 'is_deleted', 'equals', 0));
  assert.ok(hasFilter('emi_payments', 'is_disabled', 'equals', 0));
  assert.ok(hasFilter('emi_installments', 'is_disabled', 'equals', 0));

  assert.ok(parsed.ruleset.canonicalColumns.some(c => c.table === 'product_variations_pricing' && c.field === 'final_price' && c.preferredOver === 'price'));
  assert.ok(parsed.ruleset.canonicalColumns.some(c => c.table === 'frontend_products' && c.field === 'name' && c.preferredOver === 'order_items.course_name'));

  assert.ok(parsed.ruleset.hiddenColumns.some(h => h.table === 'product_variations_pricing' && h.field === 'price'));
  assert.ok(parsed.ruleset.hiddenColumns.some(h => h.table === 'order_items' && h.field === 'course_name'));
  assert.ok(parsed.ruleset.hiddenColumns.some(h => h.table === 'users' && h.field === 'otp'));

  assert.ok(parsed.ruleset.enumMappings.some(e => e.table === 'tags' && e.field === 'name' && e.exactValue === 'PDP'));
  assert.ok(parsed.ruleset.requiredGroupBy.some(g => g.table === 'product_variations_pricing' && g.field === 'user_type'));
});

test('resolveRulesetForQuery routes LEFT JOIN filters to ON and skips historical order exemptions', () => {
  const { ruleset } = parseRulesetFromText(PROD_STYLE_CONFIG, SAMPLE_MODELS);
  const validKeys = new Set(SAMPLE_MODELS.flatMap(m => m.fields.map(f => `${m.name}.${f.name}`)));

  // 1. Catalog query: product_variations_pricing LEFT JOIN product_payment_pricing
  const catalogPlan = resolveRulesetForQuery(
    ruleset,
    'product_variations_pricing',
    [{ type: 'LEFT', fromTable: 'product_variations_pricing', relatedTable: 'product_payment_pricing' }],
    validKeys
  );
  assert.equal(catalogPlan.whereFilters.length, 0);
  assert.equal(catalogPlan.leftJoinOnFilters.get('product_payment_pricing')?.length, 1);

  // 2. Historical order query: order_items LEFT JOIN frontend_products skips is_disabled = 0
  const orderPlan = resolveRulesetForQuery(
    ruleset,
    'order_items',
    [{ type: 'LEFT', fromTable: 'order_items', relatedTable: 'frontend_products' }],
    validKeys
  );
  assert.equal(orderPlan.leftJoinOnFilters.get('frontend_products')?.length ?? 0, 0);
});

test('Ruleset save, SQL compilation, and multi-dashboard recalibration work end-to-end', async (t) => {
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
      name: `EICTA Test ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `eicta_test_${suffix}`,
      currencySymbol: 'INR',
      models: {
        create: SAMPLE_MODELS.map(m => ({
          name: m.name,
          displayName: m.displayName,
          isVisible: true,
          fields: {
            create: m.fields.map(f => ({
              name: f.name,
              displayName: f.name,
              type: f.type,
              isPrimaryKey: Boolean(f.isPrimaryKey),
              isNullable: !f.isPrimaryKey,
              isUnique: Boolean(f.isPrimaryKey),
              isVisible: true,
              semanticRole: f.isPrimaryKey ? 'id' : f.type === 'decimal' ? 'metric' : f.type === 'datetime' ? 'date' : 'dimension',
              displayFormat: f.type === 'decimal' ? 'currency' : 'default'
            }))
          }
        }))
      }
    }
  });
  dataSourceId = ds.id;

  const dashboard = await prisma.dashboard.create({
    data: {
      name: `EICTA Dash ${suffix}`,
      dataSourceId,
      pages: {
        create: {
          name: 'Overview',
          sortOrder: 0,
          isPublished: true,
          slicersJson: '[]',
          widgets: {
            create: {
              title: 'Catalog Pricing by Audience',
              type: 'bar',
              layoutJson: JSON.stringify({ colSpan: 6, height: 'md', order: 0 }),
              queryConfigJson: JSON.stringify({
                baseTable: 'product_variations_pricing',
                dimensions: [{ key: 'audience', table: 'product_variations_pricing', field: 'user_type' }],
                metrics: [{ key: 'metric_val', table: 'product_variations_pricing', field: 'price', function: 'AVG', format: 'currency' }]
              }),
              visualConfigJson: JSON.stringify({ format: 'currency', currencySymbol: '₹' })
            }
          }
        }
      }
    }
  });
  dashboardId = dashboard.id;

  const superUser = await prisma.user.findFirst({ where: { globalRole: 'SUPER_ADMIN' } });
  const actorId = superUser?.id || 'test-actor';

  // Auto-suggest detects is_disabled, is_deleted, deleted_at, and price -> final_price
  const suggested = await suggestRulesetForSource(dataSourceId);
  assert.ok(suggested.ruleset.activeFilters.some(r => r.table === 'frontend_products' && r.field === 'is_disabled'));
  assert.ok(suggested.ruleset.canonicalColumns.some(c => c.table === 'product_variations_pricing' && c.field === 'final_price' && c.preferredOver === 'price'));

  const parsed = parseRulesetFromText(PROD_STYLE_CONFIG, SAMPLE_MODELS);
  const saved = await saveDataSourceRuleset(dataSourceId, actorId, {
    domainContext: parsed.domainContext,
    ruleset: parsed.ruleset,
    applyHiddenColumns: true
  });
  assert.ok(saved.hiddenFieldsUpdated >= 5);

  // Verify hidden field cannot be queried directly
  const hiddenPriceField = await prisma.schemaField.findFirst({
    where: { name: 'price', schemaModel: { dataSourceId, name: 'product_variations_pricing' } }
  });
  assert.equal(hiddenPriceField?.isVisible, false);

  // Verify SQL preview enforces frontend_products.is_disabled = 0
  const fpSql = await previewWidgetSql(dashboardId, {
    baseTable: 'frontend_products',
    dimensions: [{ key: 'name', table: 'frontend_products', field: 'name' }]
  });
  assert.match(fpSql.sql, /`frontend_products`\.`is_disabled` = \?/);
  assert.deepEqual(fpSql.parameters.slice(0, 1), [0]);

  // Verify SQL preview puts LEFT JOIN product_payment_pricing is_deleted = 0 in ON clause (not WHERE)
  const leftJoinSql = await previewWidgetSql(dashboardId, {
    baseTable: 'product_variations_pricing',
    joins: [{
      type: 'LEFT',
      fromTable: 'product_variations_pricing',
      fromColumn: 'id',
      relatedTable: 'product_payment_pricing',
      toColumn: 'product_variations_pricing_id'
    }],
    dimensions: [{ key: 'pt', table: 'product_payment_pricing', field: 'payment_type' }]
  });
  assert.match(leftJoinSql.sql, /LEFT JOIN `product_payment_pricing` ON .* AND `product_payment_pricing`\.`is_deleted` = \?/);
  assert.equal(/WHERE.*is_deleted/.test(leftJoinSql.sql), false);

  // Verify order_items -> frontend_products skips is_disabled = 0
  const orderSql = await previewWidgetSql(dashboardId, {
    baseTable: 'order_items',
    joins: [{
      type: 'LEFT',
      fromTable: 'order_items',
      fromColumn: 'product_id',
      relatedTable: 'frontend_products',
      toColumn: 'id'
    }],
    dimensions: [{ key: 'cname', table: 'frontend_products', field: 'name' }]
  });
  assert.equal(/is_disabled/.test(orderSql.sql), false);

  // Recalibrate upgrades deprecated `price` -> `final_price`, creates backup revision, refreshes semantic + recs
  const recal = await recalibrateDashboard(dashboardId, actorId, {
    updateSavedAssets: true,
    refreshSemantics: true,
    regenerateRecommendations: true,
    useAi: false
  });
  assert.ok(recal.revisionId, 'expected backup DashboardRevision');
  assert.equal(recal.widgetsUpdated, 1);
  assert.equal(recal.widgetsValidated, 1);
  assert.equal(recal.semanticRefreshed, true);
  assert.ok((recal.recommendationsCount ?? 0) > 0);

  const upgradedWidget = await prisma.dashboardWidget.findFirst({
    where: { page: { dashboardId } }
  });
  const upgradedCfg = JSON.parse(upgradedWidget.queryConfigJson);
  assert.equal(upgradedCfg.metrics[0].field, 'final_price');

  // DataSource-wide recalibration handles linked dashboards
  const dsRecal = await recalibrateDataSourceDashboards(dataSourceId, actorId, {
    updateSavedAssets: true,
    refreshSemantics: false,
    regenerateRecommendations: false
  });
  assert.equal(dsRecal.results.length, 1);
  assert.equal(dsRecal.results[0].widgetsValidated, 1);
});

test('Gemini Measures Assistant proposes validated rules/drafts, strips hallucinations, and applies cleanly', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevFetch = globalThis.fetch;
  let dataSourceId;
  let dashboardId;

  t.after(async () => {
    resetLlmClientState();
    process.env.GEMINI_API_KEY = prevGemini;
    globalThis.fetch = prevFetch;
    try {
      if (dashboardId) await prisma.dashboard.delete({ where: { id: dashboardId } }).catch(() => {});
      if (dataSourceId) await prisma.dataSource.delete({ where: { id: dataSourceId } }).catch(() => {});
    } finally {
      await prisma.$disconnect();
    }
  });

  const ds = await prisma.dataSource.create({
    data: {
      name: `Assistant Source ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `assist_${suffix}`,
      currencySymbol: 'INR',
      aiExternalConsent: true,
      models: {
        create: SAMPLE_MODELS.slice(0, 3).map(m => ({
          name: m.name,
          displayName: m.displayName,
          isVisible: true,
          fields: {
            create: m.fields.map(f => ({
              name: f.name,
              displayName: f.name,
              type: f.type,
              isPrimaryKey: Boolean(f.isPrimaryKey),
              isNullable: !f.isPrimaryKey,
              isUnique: Boolean(f.isPrimaryKey),
              isVisible: true,
              semanticRole: f.isPrimaryKey ? 'id' : f.type === 'decimal' ? 'metric' : 'dimension',
              displayFormat: f.type === 'decimal' ? 'currency' : 'default'
            }))
          }
        }))
      }
    }
  });
  dataSourceId = ds.id;

  const dashboard = await prisma.dashboard.create({
    data: { name: `Assistant Dash ${suffix}`, dataSourceId }
  });
  dashboardId = dashboard.id;

  process.env.GEMINI_API_KEY = 'test-gemini-key';
  resetLlmClientState();
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    summary: 'Configured active catalog rules and starter pricing KPI.',
                    nextSteps: [
                      { title: 'Review Ruleset', detail: 'Check active filters.', section: 'rulesets' },
                      { title: 'Approve KPI', detail: 'Approve draft measure.', section: 'semantic' }
                    ],
                    rulesetPatch: {
                      activeFilters: [
                        { table: 'frontend_products', field: 'is_disabled', operator: 'equals', value: 0 },
                        { table: 'ghost_table', field: 'deleted_at', operator: 'isNull' }
                      ],
                      canonicalColumns: [
                        { table: 'product_variations_pricing', field: 'final_price', preferredOver: 'price', role: 'price' }
                      ],
                      hiddenColumns: [
                        { table: 'product_variations_pricing', field: 'price', reason: 'Internal pre-tax price' }
                      ],
                      requiredGroupBy: [
                        { table: 'product_variations_pricing', field: 'user_type', whenMetricField: 'final_price' }
                      ],
                      enumMappings: []
                    },
                    domainContextNote: 'Always use final_price instead of price.',
                    measureDrafts: [
                      {
                        name: 'Active Courses',
                        table: 'frontend_products',
                        field: 'id',
                        function: 'COUNT_DISTINCT',
                        filters: [{ field: 'is_disabled', operator: 'equals', value: 0 }],
                        description: 'Count of active frontend courses',
                        purpose: 'Track active catalog size'
                      },
                      {
                        name: 'Fake KPI',
                        table: 'nonexistent',
                        field: 'amount',
                        function: 'SUM',
                        filters: [],
                        description: 'Should be stripped',
                        purpose: 'Test'
                      }
                    ],
                    dimensions: [
                      {
                        name: 'Delivery Mode',
                        description: 'Course variation delivery mode',
                        role: 'categorical',
                        table: 'product_variations',
                        field: 'mode'
                      }
                    ],
                    recommendedFiscalStartMonth: 4,
                    recommendRecalibrate: true
                  })
                }
              ]
            }
          }
        ]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const proposed = await proposeMeasuresAndRulesetPlan(dashboardId, 'Set up active course rules and KPI');
  assert.equal(proposed.providerUsed, 'gemini-free');
  assert.equal(proposed.plan.rulesetPatch.activeFilters.some(r => r.table === 'ghost_table'), false);
  assert.equal(proposed.plan.measureDrafts.length, 1);
  assert.equal(proposed.plan.measureDrafts[0].name, 'Active Courses');
  assert.ok(proposed.rejectedItems.length >= 2);

  const superUser = await prisma.user.findFirst({ where: { globalRole: 'SUPER_ADMIN' } });
  const actorId = superUser?.id || 'test-actor';

  const applied = await applyMeasuresAssistantPlan(dashboardId, actorId, {
    applyRuleset: true,
    applyHiddenColumns: true,
    applyMeasureDrafts: true,
    applyDimensions: true,
    runRecalibrate: false,
    plan: proposed.plan
  });
  assert.equal(applied.rulesetSaved, true);
  assert.equal(applied.hiddenFieldsUpdated, 1);
  assert.equal(applied.draftsSaved, 1);
  assert.equal(applied.dimensionsSaved, 1);
});

test('Runtime guards enforce requiredGroupBy, EXISTS availability, arithmetic expressions, and 1:N pre-aggregation against live MySQL', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const dbName = `dashmint_guard_test_${suffix}`;
  const dbUrl = new URL(process.env.DATABASE_URL);
  const adminConn = await mysql.createConnection({
    host: dbUrl.hostname,
    port: dbUrl.port ? Number(dbUrl.port) : 3306,
    user: dbUrl.username,
    password: decodeURIComponent(dbUrl.password)
  });

  let dataSourceId;
  let dashboardId;

  t.after(async () => {
    try {
      await dbPoolManager.clearAll().catch(() => {});
      if (dashboardId) await prisma.dashboard.delete({ where: { id: dashboardId } }).catch(() => {});
      if (dataSourceId) await prisma.dataSource.delete({ where: { id: dataSourceId } }).catch(() => {});
      await adminConn.query(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => {});
    } finally {
      await adminConn.end();
      await prisma.$disconnect();
    }
  });

  await adminConn.query(`CREATE DATABASE \`${dbName}\``);
  await adminConn.query(`USE \`${dbName}\``);
  await adminConn.query(`
    CREATE TABLE frontend_products (
      id INT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      is_disabled TINYINT NOT NULL DEFAULT 0
    );
  `);
  await adminConn.query(`
    CREATE TABLE product_variations (
      id INT PRIMARY KEY,
      product_id INT NOT NULL,
      mode VARCHAR(40) NOT NULL,
      status ENUM('ACTIVE','INACTIVE') NOT NULL,
      is_deleted TINYINT NOT NULL DEFAULT 0
    );
  `);
  await adminConn.query(`
    CREATE TABLE product_variations_pricing (
      id INT PRIMARY KEY,
      variation_id INT NOT NULL,
      final_price DECIMAL(10,2) NOT NULL,
      user_type VARCHAR(40) NOT NULL
    );
  `);
  await adminConn.query(`
    CREATE TABLE orders (
      id INT PRIMARY KEY,
      status VARCHAR(30) NOT NULL
    );
  `);
  await adminConn.query(`
    CREATE TABLE order_items (
      id INT PRIMARY KEY,
      order_id INT NOT NULL,
      product_id INT NOT NULL
    );
  `);
  await adminConn.query(`
    CREATE TABLE payments (
      id INT PRIMARY KEY,
      order_id INT NOT NULL,
      final_amount DECIMAL(10,2) NOT NULL,
      refund_amount DECIMAL(10,2) NOT NULL DEFAULT 0
    );
  `);

  // Course 1: available (is_disabled=0, ACTIVE non-deleted variation)
  // Course 2: unavailable (is_disabled=0, ONLY INACTIVE variation)
  // Course 3: disabled (is_disabled=1, ordered historically in order_items)
  await adminConn.query(`
    INSERT INTO frontend_products VALUES
      (1, 'Robotics Live', 0),
      (2, 'Ghost Course', 0),
      (3, 'Legacy Course', 1);
  `);
  await adminConn.query(`
    INSERT INTO product_variations VALUES
      (10, 1, 'Online', 'ACTIVE', 0),
      (20, 2, 'Online', 'INACTIVE', 0),
      (30, 3, 'Online', 'ACTIVE', 0);
  `);
  await adminConn.query(`
    INSERT INTO product_variations_pricing VALUES
      (100, 10, 500.00, 'Faculty'),
      (101, 10, 2500.00, 'Student');
  `);
  await adminConn.query(`
    INSERT INTO orders VALUES (1, 'completed'), (2, 'completed');
  `);
  await adminConn.query(`
    INSERT INTO order_items VALUES (1, 1, 1), (2, 2, 3);
  `);
  // Order 1 has 3 EMI payments (1000 + 1000 + 500 - 200 refund = 2300 net)
  // Order 2 has 1 full payment (1500 - 0 refund = 1500 net)
  // Total net revenue = 3800 across 2 distinct orders
  await adminConn.query(`
    INSERT INTO payments VALUES
      (1, 1, 1000.00, 0.00),
      (2, 1, 1000.00, 200.00),
      (3, 1, 500.00, 0.00),
      (4, 2, 1500.00, 0.00);
  `);

  const ds = await prisma.dataSource.create({
    data: {
      name: `Live Guard ${suffix}`,
      host: dbUrl.hostname,
      port: dbUrl.port ? Number(dbUrl.port) : 3306,
      username: dbUrl.username,
      password: encrypt(decodeURIComponent(dbUrl.password)),
      database: dbName,
      currencySymbol: 'INR',
      rulesetJson: {
        activeFilters: [
          { table: 'frontend_products', field: 'is_disabled', operator: 'equals', value: 0, exemptWhenJoinedFrom: ['order_items', 'orders'] },
          { table: 'product_variations', field: 'status', operator: 'equals', value: 'ACTIVE' },
          { table: 'product_variations', field: 'is_deleted', operator: 'equals', value: 0 }
        ],
        canonicalColumns: [],
        hiddenColumns: [],
        requiredGroupBy: [
          { table: 'product_variations_pricing', field: 'user_type', whenMetricField: 'final_price', note: 'Never blend prices across audiences' }
        ],
        enumMappings: [],
        existsRules: [
          {
            table: 'frontend_products',
            targetTable: 'product_variations',
            fromColumn: 'id',
            toColumn: 'product_id',
            conditions: [
              { field: 'status', operator: 'equals', value: 'ACTIVE' },
              { field: 'is_deleted', operator: 'equals', value: 0 }
            ],
            exemptWhenJoinedFrom: ['order_items', 'orders'],
            note: 'Must have >= 1 active variation'
          }
        ]
      },
      models: {
        create: [
          {
            name: 'frontend_products',
            displayName: 'Frontend Products',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'name', displayName: 'Name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
                { name: 'is_disabled', displayName: 'Is Disabled', type: 'tinyint', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
              ]
            }
          },
          {
            name: 'product_variations',
            displayName: 'Product Variations',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'product_id', displayName: 'Product Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'mode', displayName: 'Mode', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
                { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
                { name: 'is_deleted', displayName: 'Is Deleted', type: 'tinyint', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
              ]
            }
          },
          {
            name: 'product_variations_pricing',
            displayName: 'Product Variations Pricing',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'variation_id', displayName: 'Variation Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'final_price', displayName: 'Final Price', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
                { name: 'user_type', displayName: 'User Type', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
              ]
            }
          },
          {
            name: 'orders',
            displayName: 'Orders',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'status', displayName: 'Status', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
              ]
            }
          },
          {
            name: 'order_items',
            displayName: 'Order Items',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'order_id', displayName: 'Order Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'product_id', displayName: 'Product Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' }
              ]
            }
          },
          {
            name: 'payments',
            displayName: 'Payments',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'order_id', displayName: 'Order Id', type: 'int', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
                { name: 'final_amount', displayName: 'Final Amount', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
                { name: 'refund_amount', displayName: 'Refund Amount', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' }
              ]
            }
          }
        ]
      }
    }
  });
  dataSourceId = ds.id;

  const dash = await prisma.dashboard.create({
    data: { name: `Live Guard Dash ${suffix}`, dataSourceId }
  });
  dashboardId = dash.id;

  // 1. EXISTS availability excludes 'Ghost Course' (is_disabled=0 but only INACTIVE variation)
  const availRes = await executeWidgetQuery(dashboardId, {
    baseTable: 'frontend_products',
    dimensions: [{ key: 'name', table: 'frontend_products', field: 'name' }]
  });
  assert.deepEqual(availRes.data.map(r => r.name), ['Robotics Live']);

  // 2. Historical order lookup skips both is_disabled=0 and EXISTS availability
  const histRes = await executeWidgetQuery(dashboardId, {
    baseTable: 'order_items',
    joins: [{
      type: 'LEFT',
      fromTable: 'order_items',
      fromColumn: 'product_id',
      relatedTable: 'frontend_products',
      toColumn: 'id'
    }],
    dimensions: [{ key: 'name', table: 'frontend_products', field: 'name' }],
    sortBy: 'name',
    sortOrder: 'ASC'
  });
  assert.deepEqual(histRes.data.map(r => r.name), ['Legacy Course', 'Robotics Live']);

  // 3. requiredGroupBy blocks blended AVG(final_price) without user_type, passes with user_type
  await assert.rejects(
    () => executeWidgetQuery(dashboardId, {
      baseTable: 'product_variations_pricing',
      metrics: [{ key: 'avg_price', table: 'product_variations_pricing', field: 'final_price', function: 'AVG', format: 'currency' }]
    }),
    RulesetGrainError
  );
  const pricedRes = await executeWidgetQuery(dashboardId, {
    baseTable: 'product_variations_pricing',
    dimensions: [{ key: 'audience', table: 'product_variations_pricing', field: 'user_type' }],
    metrics: [{ key: 'price', table: 'product_variations_pricing', field: 'final_price', function: 'AVG', format: 'currency' }],
    sortBy: 'price',
    sortOrder: 'ASC'
  });
  assert.equal(pricedRes.data.length, 2);
  assert.equal(pricedRes.data[0].audience, 'Faculty');
  assert.equal(Number(pricedRes.data[0].price), 500);
  assert.equal(pricedRes.data[1].audience, 'Student');
  assert.equal(Number(pricedRes.data[1].price), 2500);

  // 4. Computed expression (final_amount - refund_amount) + preAggregate 1:N join on orders -> payments
  const netRevRes = await executeWidgetQuery(dashboardId, {
    baseTable: 'orders',
    joins: [{
      type: 'LEFT',
      fromTable: 'orders',
      fromColumn: 'id',
      relatedTable: 'payments',
      toColumn: 'order_id',
      preAggregate: true
    }],
    metrics: [
      { key: 'order_count', table: 'orders', field: 'id', function: 'COUNT_DISTINCT', format: 'number' },
      {
        key: 'net_revenue',
        table: 'payments',
        field: 'final_amount',
        function: 'SUM',
        format: 'currency',
        expression: { op: 'sub', rightField: 'refund_amount' }
      }
    ]
  });
  assert.equal(netRevRes.data.length, 1);
  assert.equal(Number(netRevRes.data[0].order_count), 2);
  assert.equal(Number(netRevRes.data[0].net_revenue), 3800);
});

test('generateAutoDashboard with asDraft preserves live published pages and writes draft pages', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.user.create({
    data: {
      email: `draft-auto-${suffix}@example.com`,
      passwordHash: 'hash',
      globalRole: 'SUPER_ADMIN'
    }
  });
  const ds = await prisma.dataSource.create({
    data: {
      name: `DraftAutoSource ${suffix}`,
      host: 'localhost',
      port: 3306,
      username: 'root',
      password: encrypt('secret'),
      database: `draft_auto_${suffix}`,
      currencySymbol: 'USD',
      models: {
        create: [
          {
            name: 'orders',
            displayName: 'Orders',
            isVisible: true,
            fields: {
              create: [
                {
                  name: 'id',
                  displayName: 'Order ID',
                  type: 'int',
                  isPrimaryKey: true,
                  isNullable: false,
                  isUnique: true,
                  isVisible: true,
                  semanticRole: 'id'
                },
                {
                  name: 'total_amount',
                  displayName: 'Total Amount',
                  type: 'decimal',
                  isPrimaryKey: false,
                  isNullable: false,
                  isUnique: false,
                  isVisible: true,
                  semanticRole: 'metric',
                  displayFormat: 'currency'
                },
                {
                  name: 'created_at',
                  displayName: 'Created At',
                  type: 'datetime',
                  isPrimaryKey: false,
                  isNullable: false,
                  isUnique: false,
                  isVisible: true,
                  semanticRole: 'time'
                }
              ]
            }
          }
        ]
      }
    }
  });
  const dashboard = await prisma.dashboard.create({
    data: {
      name: `DraftAutoDash ${suffix}`,
      dataSourceId: ds.id,
      pages: {
        create: [
          { name: 'Live Overview', sortOrder: 0, isPublished: true, slicersJson: '[]' },
          { name: 'Stale Draft', sortOrder: 1, isPublished: false, slicersJson: '[]' }
        ]
      }
    }
  });

  t.after(async () => {
    await prisma.dashboard.deleteMany({ where: { id: dashboard.id } });
    await prisma.dataSource.deleteMany({ where: { id: ds.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    await prisma.user.deleteMany({ where: { email: { startsWith: 'draft-auto-' } } });
    await prisma.$disconnect();
  });

  const res = await generateAutoDashboard(dashboard.id, user.id, {
    replaceExisting: true,
    asDraft: true
  });
  assert.equal(res.isDraft, true);
  assert.ok(res.pagesCreated >= 1);

  const allPages = await prisma.dashboardPage.findMany({
    where: { dashboardId: dashboard.id },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }]
  });
  const livePages = allPages.filter(p => p.isPublished);
  const draftPages = allPages.filter(p => !p.isPublished);

  assert.equal(livePages.length, 1);
  assert.equal(livePages[0].name, 'Live Overview');
  assert.ok(draftPages.length >= 1);
  assert.equal(draftPages.some(p => p.name === 'Stale Draft'), false);
});

test('detectDataSourceSchemaDrift detects added/missing tables, columns, and affected widgets', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const dbName = `dashmint_drift_test_${suffix}`;
  const dbUrl = new URL(process.env.DATABASE_URL);
  const adminConn = await mysql.createConnection({
    host: dbUrl.hostname,
    port: dbUrl.port ? Number(dbUrl.port) : 3306,
    user: dbUrl.username,
    password: decodeURIComponent(dbUrl.password)
  });

  let dataSourceId;
  let dashboardId;

  t.after(async () => {
    try {
      if (dashboardId) await prisma.dashboard.deleteMany({ where: { id: dashboardId } });
      if (dataSourceId) await prisma.dataSource.deleteMany({ where: { id: dataSourceId } });
      await adminConn.query(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => {});
    } finally {
      await adminConn.end();
      await prisma.$disconnect();
    }
  });

  await adminConn.query(`CREATE DATABASE \`${dbName}\``);
  await adminConn.query(`USE \`${dbName}\``);
  await adminConn.query('CREATE TABLE courses (id INT PRIMARY KEY, title VARCHAR(100) NOT NULL, new_live_col VARCHAR(50))');
  await adminConn.query('CREATE TABLE new_live_table (id INT PRIMARY KEY)');

  const ds = await prisma.dataSource.create({
    data: {
      name: `DriftSource ${suffix}`,
      host: dbUrl.hostname,
      port: dbUrl.port ? Number(dbUrl.port) : 3306,
      username: dbUrl.username,
      password: encrypt(decodeURIComponent(dbUrl.password)),
      database: dbName,
      models: {
        create: [
          {
            name: 'courses',
            displayName: 'Courses',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id' },
                { name: 'title', displayName: 'Title', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension' },
                { name: 'dropped_col', displayName: 'Dropped Col', type: 'decimal', isPrimaryKey: false, isNullable: true, isUnique: false, isVisible: true, semanticRole: 'metric' }
              ]
            }
          }
        ]
      }
    }
  });
  dataSourceId = ds.id;

  const dash = await prisma.dashboard.create({
    data: {
      name: `DriftDash ${suffix}`,
      dataSourceId,
      pages: {
        create: {
          name: 'Overview',
          sortOrder: 0,
          slicersJson: '[]',
          widgets: {
            create: {
              title: 'Broken Revenue Widget',
              type: 'kpi',
              layoutJson: '{"colSpan":3,"order":0}',
              visualConfigJson: '{}',
              queryConfigJson: JSON.stringify({
                baseTable: 'courses',
                metrics: [{ key: 'm1', table: 'courses', field: 'dropped_col', function: 'SUM' }]
              })
            }
          }
        }
      }
    }
  });
  dashboardId = dash.id;

  const drift = await detectDataSourceSchemaDrift(dataSourceId);
  assert.equal(drift.hasDrift, true);
  assert.deepEqual(drift.addedTables, ['new_live_table']);
  assert.deepEqual(drift.missingTables, []);
  assert.equal(drift.addedColumns.some(c => c.table === 'courses' && c.field === 'new_live_col'), true);
  assert.equal(drift.missingColumns.some(c => c.table === 'courses' && c.field === 'dropped_col'), true);
  assert.equal(drift.affectedWidgets.length, 1);
  assert.deepEqual(drift.affectedWidgets[0].missingRefs, ['courses.dropped_col']);
});

test('Auto-generated monetary widgets inherit DataSource currencySymbol & AI widget editor updates widgets cleanly', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.user.create({
    data: {
      email: `currency-ai-${suffix}@example.com`,
      passwordHash: 'hash',
      globalRole: 'SUPER_ADMIN'
    }
  });
  const ds = await prisma.dataSource.create({
    data: {
      name: `CurrAuto ${suffix}`,
      host: 'localhost',
      port: 3306,
      username: 'root',
      password: encrypt('secret'),
      database: `curr_auto_${suffix}`,
      currencySymbol: 'INR',
      models: {
        create: [
          {
            name: 'payments',
            displayName: 'Payments',
            isVisible: true,
            fields: {
              create: [
                { name: 'id', displayName: 'ID', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id' },
                { name: 'final_amount', displayName: 'Final Amount', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'metric', displayFormat: 'currency' },
                { name: 'currency', displayName: 'Currency', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension' },
                { name: 'gateway', displayName: 'Gateway', type: 'varchar', isPrimaryKey: false, isNullable: true, isUnique: false, isVisible: true, semanticRole: 'dimension' },
                { name: 'created_at', displayName: 'Created At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date' }
              ]
            }
          }
        ]
      }
    }
  });
  const dash = await prisma.dashboard.create({
    data: { name: `CurrDash ${suffix}`, dataSourceId: ds.id }
  });

  t.after(async () => {
    await prisma.dashboard.deleteMany({ where: { id: dash.id } });
    await prisma.dataSource.deleteMany({ where: { id: ds.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    await prisma.$disconnect();
  });

  const generated = await generateAutoDashboard(dash.id, user.id, { replaceExisting: true });
  const paymentsPage = generated.pages[0];
  assert.ok(paymentsPage);
  const kpi = paymentsPage.widgets.find(w => w.title === 'Total Final Amount');
  assert.ok(kpi);
  const kpiQc = JSON.parse(kpi.queryConfigJson);
  assert.equal(kpiQc.currencyCode, 'INR');
  const trend = paymentsPage.widgets.find(w => w.type === 'area');
  assert.ok(trend);
  assert.equal(JSON.parse(trend.queryConfigJson).currencyCode, 'INR');

  // Now verify editWidgetLocally fixes a missing currency widget and converts KPI -> Top 10 bar chart
  const dsFull = await prisma.dataSource.findUniqueOrThrow({
    where: { id: ds.id },
    include: { models: { include: { fields: true } } }
  });
  const fixedCurrency = editWidgetLocally(
    {
      title: 'Total Final Amount',
      type: 'kpi',
      queryConfig: {
        baseTable: 'payments',
        metrics: [{ key: 'total_primary', table: 'payments', field: 'final_amount', function: 'SUM', format: 'currency' }]
      },
      visualConfig: { format: 'currency', currencySymbol: 'INR' }
    },
    'Fix currency using INR',
    dsFull.models,
    'INR'
  );
  assert.ok(fixedCurrency);
  assert.equal(fixedCurrency.queryConfig.currencyCode, 'INR');

  const top10Bar = editWidgetLocally(
    {
      title: 'Total Final Amount',
      type: 'kpi',
      queryConfig: {
        baseTable: 'payments',
        metrics: [{ key: 'total_primary', table: 'payments', field: 'final_amount', function: 'SUM', format: 'currency' }]
      }
    },
    'Top 10 bar chart',
    dsFull.models,
    'INR'
  );
  assert.ok(top10Bar);
  assert.equal(top10Bar.type, 'bar');
  assert.equal(top10Bar.queryConfig.limit, 10);
  assert.equal(top10Bar.queryConfig.currencyCode, 'INR');
  assert.equal(top10Bar.queryConfig.dimensions?.[0].table, 'payments');
});
