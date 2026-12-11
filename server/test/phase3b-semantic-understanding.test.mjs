import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import prisma from '../dist/lib/prisma.js';
import { buildTimeGrainExpression } from '../dist/services/biQuery.js';
import {
  buildDeterministicSemanticProposal,
  saveSemanticDimension,
  transitionSemanticDimensionStatus,
  validateSemanticProposal
} from '../dist/services/semanticUnderstander.js';

test('buildTimeGrainExpression supports fiscal start months without changing calendar defaults', () => {
  assert.equal(buildTimeGrainExpression('orders', 'created_at', 'year'), 'CAST(YEAR(`orders`.`created_at`) AS CHAR)');
  assert.equal(buildTimeGrainExpression('orders', 'created_at', 'quarter'), "CONCAT(YEAR(`orders`.`created_at`), '-Q', QUARTER(`orders`.`created_at`))");

  const fyYear = buildTimeGrainExpression('orders', 'created_at', 'year', 4);
  const fyQuarter = buildTimeGrainExpression('orders', 'created_at', 'quarter', 4);
  assert.match(fyYear, /CONCAT\('FY', CASE WHEN MONTH\(`orders`\.`created_at`\) >= 4/);
  assert.match(fyQuarter, /CONCAT\('FY'.*-Q', FLOOR\(\(\(MONTH\(`orders`\.`created_at`\) - 4 \+ 12\) % 12\) \/ 3\) \+ 1\)/);
});

test('buildDeterministicSemanticProposal & validateSemanticProposal handle unfamiliar schemas and strip hallucinations', () => {
  const models = [
    {
      name: 'batches',
      displayName: 'Batches',
      isVisible: true,
      fields: [
        { name: 'id', displayName: 'Id', type: 'varchar', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
        { name: 'name', displayName: 'Name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'status', displayName: 'Status', type: 'enum', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'created_at', displayName: 'Created At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
      ]
    },
    {
      name: 'certificates',
      displayName: 'Certificates',
      isVisible: true,
      fields: [
        { name: 'id', displayName: 'Id', type: 'varchar', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
        { name: 'batch_id', displayName: 'Batch Id', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
        { name: 'code', displayName: 'Code', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'issued_at', displayName: 'Issued At', type: 'datetime', isPrimaryKey: false, isNullable: true, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' },
        { name: 'is_deleted', displayName: 'Is Deleted', type: 'tinyint', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'dimension', displayFormat: 'default' }
      ]
    },
    {
      name: 'certificate_audit_logs',
      displayName: 'Certificate Audit Logs',
      isVisible: true,
      fields: [
        { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' }
      ]
    }
  ];
  const relations = [
    { fromTable: 'certificates', fromColumn: 'batch_id', toTable: 'batches', toColumn: 'id' }
  ];

  const proposal = buildDeterministicSemanticProposal(models, relations, 'INR', new Map([['certificates', 3000], ['batches', 15]]));
  assert.equal(proposal.domain, 'certificates');
  assert.ok(proposal.measures.some(m => m.table === 'certificates' && m.function === 'COUNT_DISTINCT' && m.filters.some(f => f.field === 'is_deleted' && f.value === '0')));
  assert.ok(proposal.dimensions.some(d => d.role === 'hierarchy' && d.hierarchy?.length === 2));

  // Inject hallucinated items and verify validator strips them while keeping valid ones
  const polluted = {
    ...proposal,
    measures: [
      ...proposal.measures,
      {
        name: 'Fake Table Revenue',
        table: 'nonexistent_orders',
        field: 'amount',
        function: 'SUM',
        filters: [],
        description: 'Should be rejected',
        purpose: 'Test',
        assumptions: '',
        confidence: 0.9
      },
      {
        name: 'Invalid Text Sum',
        table: 'batches',
        field: 'name',
        function: 'SUM',
        filters: [],
        description: 'Cannot SUM a varchar column',
        purpose: 'Test',
        assumptions: '',
        confidence: 0.9
      }
    ],
    dimensions: [
      ...proposal.dimensions,
      {
        name: 'Bad Time Dimension',
        description: 'Non-date column marked as time',
        role: 'time',
        table: 'batches',
        field: 'status',
        assumptions: ''
      }
    ]
  };

  const { validated, rejectedCount } = validateSemanticProposal(polluted, models, relations, 'INR');
  assert.equal(rejectedCount, 3);
  assert.equal(validated.measures.some(m => m.name === 'Fake Table Revenue'), false);
  assert.equal(validated.measures.some(m => m.name === 'Invalid Text Sum'), false);
  assert.equal(validated.dimensions.some(d => d.name === 'Bad Time Dimension'), false);
  assert.ok(validated.measures.length >= 1);
});

test('SemanticDimension persistence supports fiscal calendars and review -> approval transitions', async (t) => {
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
      name: `Semantic Test ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `semantic_${suffix}`,
      models: {
        create: {
          name: 'enrollments',
          displayName: 'Enrollments',
          isVisible: true,
          fields: {
            create: [
              { name: 'id', displayName: 'Id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, isVisible: true, semanticRole: 'id', displayFormat: 'default' },
              { name: 'enrolled_at', displayName: 'Enrolled At', type: 'datetime', isPrimaryKey: false, isNullable: false, isUnique: false, isVisible: true, semanticRole: 'date', displayFormat: 'date' }
            ]
          }
        }
      }
    }
  });
  dataSourceId = ds.id;
  const dash = await prisma.dashboard.create({
    data: { name: `Semantic Dash ${suffix}`, dataSourceId }
  });
  dashboardId = dash.id;

  const dim = await saveSemanticDimension(dashboardId, 'admin-1', {
    name: 'Enrollment Fiscal Date',
    description: 'April-start Indian fiscal calendar on enrollment date',
    role: 'time',
    table: 'enrollments',
    field: 'enrolled_at',
    fiscalStartMonth: 4,
    status: 'draft'
  });
  assert.equal(dim.fiscalStartMonth, 4);
  assert.equal(dim.status, 'draft');

  const approved = await transitionSemanticDimensionStatus(dashboardId, dim.id, 'admin-1', {
    status: 'approved'
  });
  assert.equal(approved.status, 'approved');
});
