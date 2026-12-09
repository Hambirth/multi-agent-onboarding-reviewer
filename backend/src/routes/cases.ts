import type { DatabaseSync } from 'node:sqlite';
import express, { Router } from 'express';
import type { ErrorRequestHandler } from 'express';
import { onboardingCaseInputSchema } from '@onboarding/shared';
import { createCase, findCase, listCases } from '../database/cases.js';

const handleBodyError: ErrorRequestHandler = (error, _request, response, next) => {
  if (error.type === 'entity.parse.failed') {
    response.status(400).json({ error: 'Malformed JSON' });
    return;
  }
  if (error.type === 'entity.too.large') {
    response.status(413).json({ error: 'Request body too large' });
    return;
  }
  next(error);
};

export function caseRoutes(database: DatabaseSync): Router {
  const router = Router();

  router.get('/cases', (_request, response) => {
    response.json(listCases(database));
  });

  router.get('/cases/:id', (request, response) => {
    const onboardingCase = findCase(database, request.params.id);
    if (!onboardingCase) {
      response.status(404).json({ error: 'Onboarding case not found' });
      return;
    }
    response.json(onboardingCase);
  });

  router.post('/cases', express.json(), (request, response) => {
    const parsed = onboardingCaseInputSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: 'Invalid onboarding case',
        issues: parsed.error.issues.map(({ path, code }) => ({ path, code })),
      });
      return;
    }

    const onboardingCase = createCase(database, parsed.data);
    response.location(`/api/cases/${onboardingCase.id}`).status(201).json(onboardingCase);
  });

  router.use(handleBodyError);
  return router;
}
