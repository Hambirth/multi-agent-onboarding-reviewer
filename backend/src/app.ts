import type { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { caseRoutes } from './routes/cases.js';
import { healthRoutes } from './routes/health.js';
import { workflowRoutes } from './routes/workflows.js';

export function createApp(database: DatabaseSync, frontendDirectory?: string) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', healthRoutes(database));
  app.use('/api', caseRoutes(database));
  app.use('/api', workflowRoutes(database));

  if (frontendDirectory) {
    app.use(express.static(frontendDirectory));
  }

  return app;
}
