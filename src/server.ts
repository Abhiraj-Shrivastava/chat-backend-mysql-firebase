import { createApp } from './app';
import { config } from './config';
import { pool } from './db/mysql';

const server = createApp().listen(config.port, () => {
  console.log(`Chat API listening on http://localhost:${config.port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void pool.end());
  });
}
