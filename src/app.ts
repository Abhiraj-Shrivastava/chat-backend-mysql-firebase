import { join } from 'node:path';
import express, { ErrorRequestHandler, Express } from 'express';
import { HttpError } from './lib/errors';
import { chatRouter } from './routes/chats';
import { userRouter } from './routes/users';

const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) return next(error);
  // body-parser errors (bad JSON, payload too large) carry their own 4xx status.
  const status = error instanceof HttpError ? error.status : (error as { status?: number }).status;
  if (status !== undefined && status >= 400 && status < 500) {
    res.status(status).json({ error: (error as Error).message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'Internal server error' });
};

export function createApp(): Express {
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  // Browser page for trying out push notifications.
  app.use(express.static(join(__dirname, '..', 'public')));
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use('/user', userRouter);
  app.use('/users', userRouter);
  app.use('/chat', chatRouter);
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(errorHandler);
  return app;
}
