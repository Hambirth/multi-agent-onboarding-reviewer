import type { DatabaseSync } from 'node:sqlite';
import express, { Router } from 'express';
import { WorkflowRepository } from '../database/workflows.js';
import { CaseNotFoundError, createSupervisor, startReviewSchema } from '../orchestrator/supervisor.js';

export function workflowRoutes(database: DatabaseSync): Router {
  const router = Router();
  const repository = new WorkflowRepository(database);
  const supervisor = createSupervisor(database);

  router.post('/cases/:id/review', express.json(), async (request, response) => {
    const parsed = startReviewSchema.safeParse(request.body === undefined ? {} : request.body);
    if (!parsed.success) {
      response.status(400).json({ error: 'Invalid review request' });
      return;
    }

    try {
      const workflow = await supervisor.run(request.params.id, parsed.data);
      response.location(`/api/workflows/${workflow.workflowRunId}`).status(201).json(workflow);
    } catch (error) {
      if (!(error instanceof CaseNotFoundError)) throw error;
      response.status(404).json({ error: error.message });
    }
  });

  router.get('/workflows/:id', (request, response) => {
    const workflow = repository.get(request.params.id);
    if (!workflow) {
      response.status(404).json({ error: 'Workflow not found' });
      return;
    }
    response.json(workflow);
  });

  router.get('/workflows/:id/trace', (request, response) => {
    const trace = repository.trace(request.params.id);
    if (!trace) {
      response.status(404).json({ error: 'Workflow not found' });
      return;
    }
    response.json(trace);
  });

  return router;
}
