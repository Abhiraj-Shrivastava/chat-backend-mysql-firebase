import mysql, { Pool, PoolConnection } from 'mysql2/promise';
import { config } from '../config';

export const pool: Pool = mysql.createPool({ ...config.mysql, connectionLimit: 10, timezone: 'Z' });

// Store and read every timestamp as UTC, whatever the machine's time zone is.
pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

export async function withTransaction<T>(work: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}
