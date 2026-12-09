import type { DatabaseSync } from 'node:sqlite';
import express, { Router } from 'express';
import { z } from 'zod';
import { humanReviewRequestSchema, startReviewRequestSchema } from '@onboarding/shared';
import { HumanReviewConflictError, WorkflowNotFoundError, WorkflowRepository } from '../database/workflows.js';
import { CaseNotFoundError, createSupervisor } from '../orchestrator/supervisor.js';

export function workflowRoutes(database: DatabaseSync): Router {
  const router = Router();
  const repository = new WorkflowRepository(database);
  const supervisor = createSupervisor(database);

  router.post('/cases/:id/review', express.json(), async (request, response) => {
    const parsed = startReviewRequestSchema.safeParse(request.body === undefined ? {} : request.body);
    const caseId = z.uuid().safeParse(request.params.id);
    if (!parsed.success || !caseId.success) {
      response.status(400).json({ error: 'Invalid review request' });
      return;
    }

    try {
      const workflow = await supervisor.run(caseId.data, parsed.data);
      response.location(`/api/workflows/${workflow.workflowRunId}`).status(201).json(workflow);
    } catch (error) {
      if (!(error instanceof CaseNotFoundError)) throw error;
      response.status(404).json({ error: error.message });
    }
  });

  router.post('/workflows/:id/human-review', express.json(), (request, response) => {
    const parsed = humanReviewRequestSchema.safeParse(request.body);
    const workflowId = z.uuid().safeParse(request.params.id);
    if (!parsed.success || !workflowId.success) {
      response.status(400).json({ error: 'Invalid human review request' });
      return;
    }

    try {
      const workflow = repository.submitHumanReview(workflowId.data, parsed.data);
      response.status(201).json(workflow);
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) response.status(404).json({ error: error.message });
      else if (error instanceof HumanReviewConflictError) response.status(409).json({ error: error.message });
      else throw error;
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
