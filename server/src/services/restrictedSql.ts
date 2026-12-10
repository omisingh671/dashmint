import { escapeId, type Pool, type PoolConnection, type RowDataPacket } from 'mysql2';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { createReadOnlyCustomerPool } from '../lib/customerMysql.js';

const identifier = z.string().regex(/^[A-Za-z0-9_]+$/);
const policySchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  database: identifier,
  sslEnabled: z.boolean(),
  username: z.string().min(1),
  password: z.string().min(1),
  views: z.record(identifier, z.array(identifier).nonempty()).refine(views => Object.keys(views).length > 0)
}).strict();

type Policy = z.infer<typeof policySchema>;
export type SqlSourceLocation = Pick<Policy, 'host' | 'port' | 'database' | 'sslEnabled' | 'username'>;

export class RestrictedSqlError extends Error {
  readonly code = 'SQL_SOURCE_REVIEW_REQUIRED';
}

const deniedMessage = 'This query is outside the approved SQL source. Ask a super admin to review the SQL and reporting views.';

export function restrictedSqlError(error: unknown) {
  if (error instanceof RestrictedSqlError) return error;
  if (error instanceof Error && 'code' in error && [
    'ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_TABLEACCESS_DENIED_ERROR',
    'ER_COLUMNACCESS_DENIED_ERROR', 'ER_SPECIFIC_ACCESS_DENIED_ERROR', 'ER_PROCACCESS_DENIED_ERROR', 'ER_VIEW_INVALID'
  ].includes(String(error.code))) return new RestrictedSqlError(deniedMessage);
  return null;
}

let policies: Record<string, Policy> | undefined;
const pools = new Map<string, Pool>();

function getPolicy(sourceId: string) {
  if (!policies) {
    try {
      policies = z.record(z.string().uuid(), policySchema).parse(JSON.parse(process.env.DASHMINT_RESTRICTED_SQL_SOURCES ?? '{}'));
    } catch {
      throw new RestrictedSqlError('Restricted SQL source configuration is invalid. Ask a super admin to review it.');
    }
  }
  const policy = policies[sourceId];
  if (!policy) throw new RestrictedSqlError('This source has no approved SQL connection. Ask a super admin to configure one.');
  return policy;
}

async function validateConnection(connection: PoolConnection, sourceId: string, policy: Policy) {
  const db = connection.promise();
  const names = Object.keys(policy.views);
  const [grants] = await db.query<RowDataPacket[]>({ sql: 'SHOW GRANTS FOR CURRENT_USER', timeout: 5000 });
  const allowed = names.map(view => `GRANT SELECT ON ${escapeId(policy.database, true)}.${escapeId(view, true)} TO `);
  const actual = grants.map(row => String(Object.values(row)[0]));
  if (actual.some(grant => /WITH GRANT OPTION/i.test(grant) ||
      (!grant.startsWith('GRANT USAGE ON *.* TO ') && !allowed.some(prefix => grant.startsWith(prefix)))) ||
      !allowed.every(prefix => actual.some(grant => grant.startsWith(prefix)))) {
    throw new RestrictedSqlError('The SQL account must have SELECT grants only on the approved views.');
  }

  const [[role]] = await db.query<RowDataPacket[]>({ sql: 'SELECT CURRENT_ROLE() AS activeRole', timeout: 5000 });
  if (role?.activeRole !== 'NONE') throw new RestrictedSqlError('The approved SQL account must have no active database roles.');

  const [columns] = await db.query<RowDataPacket[]>({
    sql: `SELECT t.TABLE_NAME AS name, c.COLUMN_NAME AS columnName
      FROM information_schema.TABLES t
      JOIN information_schema.COLUMNS c ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
      WHERE t.TABLE_SCHEMA = ? AND t.TABLE_TYPE = 'VIEW' AND t.TABLE_NAME IN (?)
      ORDER BY t.TABLE_NAME, c.ORDINAL_POSITION`,
    values: [policy.database, names],
    timeout: 5000
  });
  for (const [view, expected] of Object.entries(policy.views)) {
    const actualColumns = columns.filter(column => column.name === view).map(column => column.columnName);
    if (actualColumns.length !== expected.length || actualColumns.some((column, index) => column !== expected[index])) {
      throw new RestrictedSqlError('An approved SQL view no longer matches its reviewed columns.');
    }
  }
  const hidden = await prisma.schemaModel.findFirst({
    where: { dataSourceId: sourceId, name: { in: names }, OR: [{ isVisible: false }, { fields: { some: { isVisible: false } } }] },
    select: { id: true }
  });
  if (hidden) throw new RestrictedSqlError('An approved SQL view has hidden catalog fields. Review the view and SQL policy.');
}

export async function acquireRestrictedSqlConnection(sourceId: string, proposed?: SqlSourceLocation) {
  const policy = getPolicy(sourceId);
  const source = proposed ?? await prisma.dataSource.findUnique({
    where: { id: sourceId },
    select: { host: true, port: true, database: true, sslEnabled: true, username: true }
  });
  if (!source || policy.host !== source.host || policy.port !== source.port || policy.database !== source.database ||
      policy.sslEnabled !== source.sslEnabled || policy.username === source.username) {
    throw new RestrictedSqlError('The approved SQL connection must match this source and use a separate MySQL account.');
  }

  let pool = pools.get(sourceId);
  if (!pool) {
    pool = createReadOnlyCustomerPool({ ...policy, user: policy.username });
    pools.set(sourceId, pool);
  }
  let connection: PoolConnection | undefined;
  try {
    connection = await new Promise<PoolConnection>((resolve, reject) => {
      pool.getConnection((error, acquired) => error ? reject(error) : resolve(acquired));
    });
    await validateConnection(connection, sourceId, policy);
    return connection;
  } catch (error) {
    connection?.destroy();
    throw restrictedSqlError(error) ?? new RestrictedSqlError('The approved SQL connection could not be verified.');
  }
}

export async function withRestrictedSql<T>(sourceId: string, execute: (connection: ReturnType<PoolConnection['promise']>) => Promise<T>, proposed?: SqlSourceLocation) {
  const connection = await acquireRestrictedSqlConnection(sourceId, proposed);
  try {
    return await execute(connection.promise());
  } catch (error) {
    throw restrictedSqlError(error) ?? error;
  } finally {
    connection.release();
  }
}
