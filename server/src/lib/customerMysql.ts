import mysql from 'mysql2';
import mysqlPromise from 'mysql2/promise';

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
    queueLimit: 0,
    multipleStatements: false,
    ssl: cfg.sslEnabled ? { rejectUnauthorized: true, verifyIdentity: true } : undefined
  });

  pool.on('connection', (rawConn) => {
    rawConn.query('SET SESSION TRANSACTION READ ONLY');
  });

  return pool;
}
