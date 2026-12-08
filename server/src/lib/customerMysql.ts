import mysql from 'mysql2/promise';

export interface CustomerMysqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  sslEnabled?: boolean;
  connectTimeout?: number;
}

/**
 * Creates a standalone read-only MySQL connection with `multipleStatements: false`
 * and `SET SESSION TRANSACTION READ ONLY` enforced at the session level.
 */
export async function createReadOnlyCustomerConnection(
  cfg: CustomerMysqlConfig
): Promise<mysql.Connection> {
  const connection = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    connectTimeout: cfg.connectTimeout,
    multipleStatements: false,
    ssl: cfg.sslEnabled ? { rejectUnauthorized: false } : undefined
  });

  await connection.query('SET SESSION TRANSACTION READ ONLY');
  return connection;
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
    connectionLimit: 10,
    queueLimit: 0,
    multipleStatements: false,
    ssl: cfg.sslEnabled ? { rejectUnauthorized: false } : undefined
  });

  // mysql2/promise exposes the underlying callback Pool on `.pool`
  const rawPool = (pool as unknown as {
    pool?: {
      on: (
        ev: 'connection',
        cb: (conn: { query: (sql: string) => void }) => void
      ) => void;
    };
  }).pool;

  rawPool?.on('connection', (rawConn) => {
    rawConn.query('SET SESSION TRANSACTION READ ONLY');
  });

  return pool;
}
