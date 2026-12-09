import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import prisma from '../dist/lib/prisma.js';
import {
  isSensitiveField,
  parsePrismaSchemaText,
  syncDataSourceSchema
} from '../dist/services/introspect.js';
import { SourceCompatibilityError } from '../dist/services/sourceCompatibility.js';

test('DM-06: Prisma parser handles datasource, generator, enum, block comments, and @map(name: ...)', () => {
  const schema = `
    /* Leading block comment
       spanning lines */
    datasource db {
      provider = "mysql"
    }

    generator client {
      provider = "prisma-client-js"
    }

    enum OrderStatus {
      PENDING
      PAID
    }

    model SalesOrder {
      id        Int         @id
      status    OrderStatus
      orderedAt DateTime    @map(name: "ordered_at")
      amount    Decimal
      @@map(name: "sales_orders")
    }
  `;

  const parsed = parsePrismaSchemaText(schema);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'sales_orders');
  assert.deepEqual(
    parsed[0].fields.map(f => ({ name: f.name, type: f.type, role: f.semanticRole })),
    [
      { name: 'id', type: 'int', role: 'id' },
      { name: 'status', type: 'enum', role: 'dimension' },
      { name: 'ordered_at', type: 'datetime', role: 'date' },
      { name: 'amount', type: 'decimal', role: 'metric' }
    ]
  );
});

test('DM-18 & DM-11: Sensitive defaults hide PII/secrets and refresh blocks incompatible type & SQL changes', async (t) => {
  assert.equal(isSensitiveField('password_hash', 'varchar'), true);
  assert.equal(isSensitiveField('email', 'varchar'), true);
  assert.equal(isSensitiveField('phone_number', 'varchar'), true);
  assert.equal(isSensitiveField('salary', 'decimal'), true);
  assert.equal(isSensitiveField('insurance_provider', 'varchar'), true);
  assert.equal(isSensitiveField('full_name', 'varchar'), false);
  assert.equal(isSensitiveField('amount', 'decimal'), false);
  assert.equal(isSensitiveField('gross_pay', 'decimal'), false);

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
      name: `Phase2 Test ${suffix}`,
      host: '127.0.0.1',
      port: 3306,
      username: 'schema_only',
      password: '',
      database: `phase2_test_${suffix}`
    }
  });
  dataSourceId = ds.id;

  const initialSync = await syncDataSourceSchema(dataSourceId, [
    {
      name: 'patients',
      fields: [
        { name: 'id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, semanticRole: 'id', displayFormat: 'default' },
        { name: 'patient_name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'email', type: 'varchar', isPrimaryKey: false, isNullable: true, isUnique: false, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'visit_fee', type: 'decimal', isPrimaryKey: false, isNullable: false, isUnique: false, semanticRole: 'metric', displayFormat: 'currency' }
      ]
    }
  ]);

  assert.deepEqual(
    initialSync.hiddenSensitiveFields.map(f => f.field).sort(),
    ['email', 'patient_name']
  );

  const stored = await prisma.schemaModel.findFirst({
    where: { dataSourceId, name: 'patients' },
    include: { fields: true }
  });
  assert.equal(stored.fields.find(f => f.name === 'email').isVisible, false);
  assert.equal(stored.fields.find(f => f.name === 'patient_name').isVisible, false);
  assert.equal(stored.fields.find(f => f.name === 'visit_fee').isVisible, true);

  const dash = await prisma.dashboard.create({
    data: { name: `Phase2 Dash ${suffix}`, dataSourceId }
  });
  dashboardId = dash.id;

  await prisma.report.create({
    data: {
      dashboardId,
      name: 'Fee Report',
      baseTable: 'patients',
      columnsJson: JSON.stringify([{ table: 'patients', field: 'visit_fee', function: 'SUM' }]),
      joinsJson: '[]',
      filtersJson: '[]'
    }
  });

  await prisma.report.create({
    data: {
      dashboardId,
      name: 'Fee SQL',
      baseTable: 'custom_sql',
      customSql: 'SELECT SUM(visit_fee) AS total FROM patients',
      columnsJson: '[]',
      joinsJson: '[]',
      filtersJson: '[]'
    }
  });

  // Compatible numeric widening (decimal -> double) succeeds
  await syncDataSourceSchema(dataSourceId, [
    {
      name: 'patients',
      fields: [
        { name: 'id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, semanticRole: 'id', displayFormat: 'default' },
        { name: 'patient_name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'email', type: 'varchar', isPrimaryKey: false, isNullable: true, isUnique: false, semanticRole: 'dimension', displayFormat: 'default' },
        { name: 'visit_fee', type: 'double', isPrimaryKey: false, isNullable: false, isUnique: false, semanticRole: 'metric', displayFormat: 'currency' }
      ]
    }
  ]);

  // Incompatible type change (double -> varchar) is blocked
  await assert.rejects(
    syncDataSourceSchema(dataSourceId, [
      {
        name: 'patients',
        fields: [
          { name: 'id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, semanticRole: 'id', displayFormat: 'default' },
          { name: 'patient_name', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, semanticRole: 'dimension', displayFormat: 'default' },
          { name: 'email', type: 'varchar', isPrimaryKey: false, isNullable: true, isUnique: false, semanticRole: 'dimension', displayFormat: 'default' },
          { name: 'visit_fee', type: 'varchar', isPrimaryKey: false, isNullable: false, isUnique: false, semanticRole: 'dimension', displayFormat: 'default' }
        ]
      }
    ]),
    (err) => err instanceof SourceCompatibilityError && err.affected.some(a => a.title === 'Fee Report')
  );

  // Removing table referenced by Custom SQL is blocked
  await prisma.report.deleteMany({ where: { dashboardId, name: 'Fee Report' } });
  await assert.rejects(
    syncDataSourceSchema(dataSourceId, [
      {
        name: 'other_table',
        fields: [
          { name: 'id', type: 'int', isPrimaryKey: true, isNullable: false, isUnique: true, semanticRole: 'id', displayFormat: 'default' }
        ]
      }
    ]),
    (err) => err instanceof SourceCompatibilityError && err.affected.some(a => a.title === 'Fee SQL')
  );
});
