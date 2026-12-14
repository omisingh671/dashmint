import mysql from 'mysql2';
import mysqlPromise from 'mysql2/promise';

export const READ_TIMEOUT_MS = 30_000;
export const EXPORT_TIMEOUT_MS = 120_000;
export const MAX_PAGE_SIZE = 50_000;

export function pagination(page: number | undefined, limit: number | undefined, defaultLimit: number) {
  const size = Number.isSafeInteger(limit) && limit! > 0 ? Math.min(limit!, MAX_PAGE_SIZE) : defaultLimit;
  const number = Number.isSafeInteger(page) && page! > 0 ? Math.min(page!, 100_000) : 1;
  return { page: number, limit: size, offset: (number - 1) * size };
}

export async function readSnapshot<T>(connection: mysqlPromise.Connection, read: () => Promise<T>): Promise<T> {
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    return await read();
  } finally {
    try {
      await connection.rollback();
    } catch (error) {
      connection.destroy();
      throw error;
    }
  }
}

export interface CustomerMysqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  sslEnabled?: boolean;
  connectTimeout?: number;
}

export function isMissingMySqlObject(error: unknown): boolean {
  return error instanceof Error && 'code' in error &&
    (error.code === 'ER_BAD_FIELD_ERROR' || error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_VIEW_INVALID');
}

export function isQueryTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  const errno = (error as { errno?: unknown }).errno;
  return (
    code === 'ER_QUERY_TIMEOUT' ||
    code === 'PROTOCOL_SEQUENCE_TIMEOUT' ||
    errno === 3024 ||
    errno === 1317 ||
    /maximum statement execution time exceeded|query execution was interrupted/i.test(error.message)
  );
}

export class QueryCancelledError extends Error {
  constructor(message = 'Query cancelled because the request was closed.') {
    super(message);
    this.name = 'QueryCancelledError';
  }
}

/**
 * Creates a standalone read-only MySQL connection with `multipleStatements: false`
 * and `SET SESSION TRANSACTION READ ONLY` enforced at the session level.
 */
export async function createReadOnlyCustomerConnection(
  cfg: CustomerMysqlConfig
): Promise<mysqlPromise.Connection> {
  const connection = await mysqlPromise.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    connectTimeout: cfg.connectTimeout,
    multipleStatements: false,
    ssl: cfg.sslEnabled ? { rejectUnauthorized: true, verifyIdentity: true } : undefined
  });

  try {
    await connection.query({ sql: 'SET SESSION TRANSACTION READ ONLY', timeout: cfg.connectTimeout ?? 8000 });
    return connection;
  } catch (error) {
    connection.destroy();
    throw error;
  }
}

/**
 * Creates a pooled MySQL client where every new physical connection immediately
 * executes `SET SESSION TRANSACTION READ ONLY` before running any query.
 */
export function createReadOnlyCustomerPool(cfg: CustomerMysqlConfig): mysql.Pool {
  const pool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    waitForConnections: true,
    supportBigNumbers: true,
    connectionLimit: 10,
    queueLimit: 40,
    connectTimeout: cfg.connectTimeout ?? 8000,
    multipleStatements: false,
    ssl: cfg.sslEnabled ? { rejectUnauthorized: true, verifyIdentity: true } : undefined
  });

  pool.on('connection', (rawConn) => {
    const onError = (error: Error | null) => { if (error) rawConn.destroy(); };
    rawConn.query('SET SESSION TRANSACTION READ ONLY', onError);
    rawConn.query('SET SESSION max_execution_time = ?', [READ_TIMEOUT_MS], onError);
  });

  return pool;
}
