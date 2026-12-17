import { randomUUID } from 'node:crypto';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/mysql';
import { conflict, notFound } from '../lib/errors';

export interface User {
  id: string;
  name: string;
}

export async function createUser(name: string, id: string = randomUUID()): Promise<User> {
  try {
    await pool.execute('INSERT INTO users (id, name) VALUES (?, ?)', [id, name]);
  } catch (error) {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw conflict(`User ${id} already exists`);
    throw error;
  }
  return { id, name };
}

export async function assertUsersExist(userIds: string[]): Promise<void> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT id FROM users WHERE id IN (?)', [userIds]);
  const found = new Set(rows.map((row) => String(row['id'])));
  const missing = userIds.filter((id) => !found.has(id));
  if (missing.length > 0) throw notFound(`Unknown user(s): ${missing.join(', ')}`);
}
