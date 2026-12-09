import type { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { healthRoutes } from './routes/health.js';

export function createApp(database: DatabaseSync, frontendDirectory?: string) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', healthRoutes(database));

  if (frontendDirectory) {
    app.use(express.static(frontendDirectory));
  }

  return app;
}
