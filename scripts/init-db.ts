import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import mysql from 'mysql2/promise';
import { config } from '../src/config';

async function main(): Promise<void> {
  const { database, ...server } = config.mysql;
  const conn = await mysql.createConnection({ ...server, multipleStatements: true });
  try {
    await conn.query('CREATE DATABASE IF NOT EXISTS ??', [database]);
    await conn.changeUser({ database });
    await conn.query(readFileSync(join(__dirname, '..', 'sql', 'schema.sql'), 'utf8'));
    console.log(`Database "${database}" is ready`);
  } finally {
    await conn.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
