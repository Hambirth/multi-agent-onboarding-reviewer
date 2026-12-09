import type { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { caseRoutes } from './routes/cases.js';
import { healthRoutes } from './routes/health.js';

export function createApp(database: DatabaseSync, frontendDirectory?: string) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', healthRoutes(database));
  app.use('/api', caseRoutes(database));

  if (frontendDirectory) {
    app.use(express.static(frontendDirectory));
  }

  return app;
}
