import 'dotenv/config';

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

export const config = {
  port: int('PORT', 3000),
  mysql: {
    host: process.env['MYSQL_HOST'] ?? '127.0.0.1',
    port: int('MYSQL_PORT', 3306),
    user: process.env['MYSQL_USER'] ?? 'root',
    password: process.env['MYSQL_PASSWORD'] ?? 'demo-chat',
    database: process.env['MYSQL_DATABASE'] ?? 'chat_app',
  },
  firebaseProjectId: process.env['FIREBASE_PROJECT_ID'] ?? '',
};
