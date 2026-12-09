import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { executionTraceSchema, workflowSummarySchema } from '@onboarding/shared';
import { createApp } from '../src/app.js';
import { seedDatabase } from '../src/database/seed.js';
import { openDatabase } from '../src/database/sqlite.js';
import { WorkflowRepository } from '../src/database/workflows.js';
import { createSupervisor } from '../src/orchestrator/supervisor.js';

it('retrieves the original recommendation, human decision, and ordered audit events after reopening SQLite', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'onboarding-workflow-test-'));
  const path = join(directory, 'workflow.sqlite');
  let database: ReturnType<typeof openDatabase> | undefined;
  try {
    database = openDatabase(path);
    seedDatabase(database);
    const run = await createSupervisor(database).run('00000000-0000-4000-8000-000000000001');
    expect(run).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', aiRecommendation: 'APPROVE' });
    const decision = { decision: 'REJECT', reason: 'Synthetic reviewer entered a conflicting decision.' } as const;
    const reviewed = new WorkflowRepository(database).submitHumanReview(run.workflowRunId, decision);
    const originalReviewId = reviewed.humanReview?.reviewId;
    expect(originalReviewId).toBeTruthy();
    database.close();
    database = undefined;

    database = openDatabase(path);
    const server = createApp(database).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${address.port}/api/workflows/${run.workflowRunId}`;
      const [summaryResponse, traceResponse] = await Promise.all([fetch(base), fetch(`${base}/trace`)]);
      expect(summaryResponse.status).toBe(200);
      expect(traceResponse.status).toBe(200);
      const summary = workflowSummarySchema.parse(await summaryResponse.json());
      const trace = executionTraceSchema.parse(await traceResponse.json());
      expect(summary).toEqual(reviewed);
      expect(trace).toMatchObject({
        state: 'COMPLETED', recommendation: 'APPROVE', aiRecommendation: 'APPROVE',
        humanReview: { ...decision, reviewId: originalReviewId, reviewerId: 'synthetic-assessment-reviewer' },
      });
      const events = trace.events.filter(({ event }) =>
        event === 'POLICY_EVALUATED' || event === 'HUMAN_REVIEW_RECORDED' || event === 'STATE_CHANGED');
      expect(events.slice(-4)).toMatchObject([
        { event: 'POLICY_EVALUATED', policyDecision: { action: 'HUMAN_REVIEW', version: 'onboarding-autonomy-v2' } },
        { event: 'STATE_CHANGED', status: 'AWAITING_HUMAN_REVIEW' },
        { event: 'HUMAN_REVIEW_RECORDED', humanReview: { reviewId: originalReviewId, decision: 'REJECT' } },
        { event: 'STATE_CHANGED', status: 'COMPLETED' },
      ]);
      const audit = database.prepare(`
        SELECT details_json FROM audit_logs WHERE workflow_run_id = ? ORDER BY rowid
      `).all(run.workflowRunId);
      expect(audit.map(({ details_json }) => JSON.parse(String(details_json)))).toEqual(trace.events);
      expect(JSON.stringify(trace.events)).not.toContain(decision.reason);
      expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  } finally {
    database?.close();
    for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    rmdirSync(directory);
  }
});
