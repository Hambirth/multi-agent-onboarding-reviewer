import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import type { HealthResponse } from '@onboarding/shared';

export function healthRoutes(database: DatabaseSync): Router {
  const router = Router();

  router.get('/health', (_request, response) => {
    try {
      database.prepare('SELECT 1').get();
    } catch {
      response.status(503).json({ status: 'unavailable' } satisfies HealthResponse);
      return;
    }

    response.json({ status: 'ok' } satisfies HealthResponse);
  });

  return router;
}
