import type { Pool, RowDataPacket } from 'mysql2/promise';

export async function hasPhysicalKey(pool: Pool, table: string, key: string[], nonNull = key) {
  const [[columns], [indexes]] = await Promise.all([
    pool.query<RowDataPacket[]>(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND IS_NULLABLE = 'NO' AND COLUMN_NAME IN (?)",
      [table, nonNull]
    ),
    pool.query<RowDataPacket[]>(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND NON_UNIQUE = 0
       GROUP BY INDEX_NAME HAVING COUNT(*) = ? AND SUM(COLUMN_NAME IN (?)) = ?`,
      [table, key.length, key, key.length]
    )
  ]);
  return columns.length === nonNull.length && indexes.length > 0;
}
