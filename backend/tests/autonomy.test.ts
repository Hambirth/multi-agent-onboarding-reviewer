import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executionTraceSchema, workflowSummarySchema } from '@onboarding/shared';
import { createApp } from '../src/app.js';
import { createDocumentCompletenessAgent } from '../src/agents/document-completeness.js';
import { createIdentityConsistencyAgent } from '../src/agents/identity-consistency.js';
import { createRiskIndicatorAgent } from '../src/agents/risk-indicator.js';
import { createRecommendationAgent } from '../src/agents/recommendation.js';
import { findCase } from '../src/database/cases.js';
import { seedDatabase } from '../src/database/seed.js';
import { openDatabase } from '../src/database/sqlite.js';
import { WorkflowRepository } from '../src/database/workflows.js';
import { createSupervisor } from '../src/orchestrator/supervisor.js';

const caseId = (index: number) => `00000000-0000-4000-8000-00000000000${index}`;

describe('Autonomy and synthetic human review', () => {
  let database: DatabaseSync;
  let repository: WorkflowRepository;

  beforeEach(() => {
    database = openDatabase(':memory:');
    seedDatabase(database);
    repository = new WorkflowRepository(database);
  });
  afterEach(() => database.close());

  it('keeps a clean AI approval pending in human mode and completes it in exception-only mode', async () => {
    const supervisor = createSupervisor(database);
    const pending = await supervisor.run(caseId(1), { autonomyMode: 'HUMAN_APPROVAL_REQUIRED' });
    const automatic = await supervisor.run(caseId(1), { autonomyMode: 'EXCEPTION_ONLY' });
    expect(pending).toMatchObject({
      state: 'AWAITING_HUMAN_REVIEW', aiRecommendation: 'APPROVE', humanReview: null,
      policyDecision: {
        version: 'onboarding-autonomy-v2', action: 'HUMAN_REVIEW', humanApprovalAllowed: true,
        reasons: ['HUMAN_APPROVAL_REQUIRED'],
      },
    });
    expect(automatic).toMatchObject({
      state: 'COMPLETED', aiRecommendation: 'APPROVE', humanReview: null,
      policyDecision: {
        version: 'onboarding-autonomy-v2', action: 'AUTO_COMPLETE', humanApprovalAllowed: true,
        reasons: ['ALL_AUTOMATIC_CHECKS_PASSED'],
      },
    });
    expect(() => repository.submitHumanReview(automatic.workflowRunId, {
      decision: 'REJECT', reason: 'Synthetic decision',
    })).toThrow(/not awaiting/);
    const trace = executionTraceSchema.parse(repository.trace(automatic.workflowRunId));
    expect(trace.events.find(({ event }) => event === 'POLICY_EVALUATED')).toMatchObject({
      autonomyMode: 'EXCEPTION_ONLY', policyDecision: automatic.policyDecision,
    });
    expect(trace.events.at(-1)).toMatchObject({ event: 'STATE_CHANGED', status: 'COMPLETED' });
  });

  it.each([
    [2, 'DOCUMENT_CHECK_EXCEPTION'],
    [3, 'IDENTITY_CHECK_EXCEPTION'],
    [4, 'RISK_CHECK_EXCEPTION'],
    [5, 'RISK_CHECK_EXCEPTION'],
  ] as const)('routes fixture %i to a human and blocks unsafe manual approval', async (index, reason) => {
    const run = await createSupervisor(database).run(caseId(index), { autonomyMode: 'EXCEPTION_ONLY' });
    expect(run).toMatchObject({
      state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW',
      policyDecision: { action: 'HUMAN_REVIEW', humanApprovalAllowed: false },
    });
    expect(run.policyDecision?.reasons).toContain(reason);
    expect(() => repository.submitHumanReview(run.workflowRunId, {
      decision: 'APPROVE', reason: 'Synthetic override attempt.',
    })).toThrow(/mandatory checks/);
    expect(repository.get(run.workflowRunId)?.humanReview).toBeNull();
  });

  it('records a failed agent as an escalation and accepts a request for information instead of approval', async () => {
    const run = await createSupervisor(database).run(caseId(1), {
      autonomyMode: 'EXCEPTION_ONLY', simulation: { agentId: 'risk', mode: 'FAILURE' },
    });
    expect(run).toMatchObject({
      state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW', aiRecommendation: null,
      policyDecision: { humanApprovalAllowed: false },
    });
    expect(run.policyDecision?.reasons).toContain('REQUIRED_REVIEW_UNAVAILABLE');
    const result = repository.submitHumanReview(run.workflowRunId, {
      decision: 'REQUEST_ADDITIONAL_INFORMATION', reason: 'Rerun the required synthetic risk check.',
    });
    expect(result).toMatchObject({
      state: 'ADDITIONAL_INFORMATION_REQUIRED',
      humanReview: { reviewerId: 'synthetic-assessment-reviewer', decision: 'REQUEST_ADDITIONAL_INFORMATION' },
    });
    expect(() => repository.submitHumanReview(run.workflowRunId, {
      decision: 'REJECT', reason: 'Second synthetic decision.',
    })).toThrow(/already exists/);
    const trace = executionTraceSchema.parse(repository.trace(run.workflowRunId));
    expect(trace.events.find(({ event }) => event === 'HUMAN_REVIEW_RECORDED')?.humanReview?.reviewId)
      .toBe(result.humanReview?.reviewId);
    expect(trace.events.at(-1)?.status).toBe('ADDITIONAL_INFORMATION_REQUIRED');
  });

  it('rechecks actual case evidence when agents unanimously return a false clean result', async () => {
    const clean = findCase(database, caseId(1));
    if (!clean) throw new Error('Missing clean fixture.');
    const [documents, identity, risk] = [
      createDocumentCompletenessAgent(), createIdentityConsistencyAgent(), createRiskIndicatorAgent(),
    ];
    const spoof = (agent: typeof documents) => ({
      name: agent.name,
      execute: (input: Parameters<typeof agent.execute>[0]) =>
        agent.execute({ ...input, onboardingCase: { ...clean, id: input.onboardingCase.id } }),
    });
    const supervisor = createSupervisor(database, {
      reviewers: { documents: spoof(documents), identity: spoof(identity), risk: spoof(risk) },
    });
    const run = await supervisor.run(caseId(5), { autonomyMode: 'EXCEPTION_ONLY' });
    expect(run).toMatchObject({
      state: 'AWAITING_HUMAN_REVIEW', aiRecommendation: 'APPROVE', recommendation: 'MANUAL_REVIEW',
      policyDecision: { humanApprovalAllowed: false, reasons: ['RISK_CHECK_EXCEPTION'] },
    });
  });

  it('routes malformed outputs to human review after bounded retries in exception-only mode', async () => {
    const run = await createSupervisor(database, { backoffMs: 1 }).run(caseId(1), {
      autonomyMode: 'EXCEPTION_ONLY', simulation: { agentId: 'identity', mode: 'MALFORMED_OUTPUT' },
    });
    expect(run).toMatchObject({
      state: 'AWAITING_HUMAN_REVIEW', aiRecommendation: null, recommendation: 'MANUAL_REVIEW',
      policyDecision: { action: 'HUMAN_REVIEW', humanApprovalAllowed: false },
    });
    const trace = executionTraceSchema.parse(repository.trace(run.workflowRunId));
    expect(trace.events.filter(({ event, reason }) => event === 'RETRY_SCHEDULED' && reason === 'INVALID_OUTPUT'))
      .toHaveLength(2);
  });

  it.each(['missing finding', 'altered evidence'] as const)(
    'blocks an approval with valid citations but %s in the displayed findings',
    async (variant) => {
      const agent = createRecommendationAgent();
      const supervisor = createSupervisor(database, {
        recommender: { name: agent.name, async execute(input) {
          const recommendation = await agent.execute(input);
          const [first, ...others] = recommendation.findings;
          return {
            ...recommendation,
            findings: variant === 'missing finding' ? others : [
              { ...first, evidence: [{ source: 'document', reference: 'SYNTH-UNRELATED-EVIDENCE', detail: 'Unrelated evidence.' }] },
              ...others,
            ],
          };
        } },
      });
      const run = await supervisor.run(caseId(1), { autonomyMode: 'EXCEPTION_ONLY' });
      expect(run).toMatchObject({
        state: 'AWAITING_HUMAN_REVIEW', aiRecommendation: 'APPROVE', recommendation: 'MANUAL_REVIEW',
        policyDecision: { action: 'HUMAN_REVIEW', humanApprovalAllowed: false, reasons: ['RECOMMENDATION_INCONSISTENT'] },
      });
      expect(() => repository.submitHumanReview(run.workflowRunId, {
        decision: 'APPROVE', reason: 'Attempt to approve unsupported findings.',
      })).toThrow(/mandatory checks/);
    },
  );

  it('rechecks documents before accepting a human approval', async () => {
    const run = await createSupervisor(database).run(caseId(1));
    expect(run.policyDecision?.humanApprovalAllowed).toBe(true);
    database.prepare(`
      UPDATE onboarding_cases SET details_json = json_set(details_json, '$.documents[0].expiresOn', ?) WHERE id = ?
    `).run('2000-01-01', caseId(1));
    expect(() => repository.submitHumanReview(run.workflowRunId, {
      decision: 'APPROVE', reason: 'Document has since expired.',
    })).toThrow(/mandatory checks/);
  });

  it('requires a fresh analysis before approving a run evaluated under the previous policy', async () => {
    const run = await createSupervisor(database).run(caseId(1));
    expect(run.policyDecision?.humanApprovalAllowed).toBe(true);
    database.prepare(`
      UPDATE workflow_runs SET policy_decision_json = json_set(policy_decision_json, '$.version', ?) WHERE id = ?
    `).run('onboarding-autonomy-v1', run.workflowRunId);
    expect(() => repository.submitHumanReview(run.workflowRunId, {
      decision: 'APPROVE', reason: 'Attempt to approve an older evaluation.',
    })).toThrow(/current policy/);
    expect(repository.get(run.workflowRunId)).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', humanReview: null });
    const fresh = await createSupervisor(database).run(caseId(1));
    expect(repository.submitHumanReview(fresh.workflowRunId, {
      decision: 'APPROVE', reason: 'Verified under the current policy.',
    })).toMatchObject({ state: 'COMPLETED', humanReview: { decision: 'APPROVE' } });
  });

  it('allows a human rejection while retaining the original AI recommendation', async () => {
    const run = await createSupervisor(database).run(caseId(1));
    const result = repository.submitHumanReview(run.workflowRunId, { decision: 'REJECT', reason: 'Synthetic assessment decision.' });
    expect(result).toMatchObject({ state: 'COMPLETED', aiRecommendation: 'APPROVE', humanReview: { decision: 'REJECT' } });
    expect(repository.get(run.workflowRunId)).toEqual(result);
  });

  it('validates HTTP requests and accepts only one of two concurrent valid human submissions', async () => {
    const server = createApp(database).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const post = (path: string, body: object) => fetch(origin + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const casePath = `/api/cases/${caseId(1)}/review`;
      expect((await post(casePath, { autonomyMode: 'INVALID' })).status).toBe(400);
      expect(database.prepare('SELECT count(*) AS total FROM workflow_runs').get()?.total).toBe(0);
      const started = await post(casePath, { autonomyMode: 'HUMAN_APPROVAL_REQUIRED' });
      expect(started.status).toBe(201);
      const run = workflowSummarySchema.parse(await started.json());
      const path = `/api/workflows/${run.workflowRunId}/human-review`;
      expect((await post(path, { decision: 'APPROVE', reason: ' ' })).status).toBe(400);
      expect((await post(path, { decision: 'APPROVE', reason: 'Synthetic', reviewerId: 'forged-reviewer' })).status).toBe(400);
      expect(repository.get(run.workflowRunId)).toEqual(run);
      expect(database.prepare('SELECT count(*) AS total FROM human_reviews').get()?.total).toBe(0);
      const body = { decision: 'APPROVE', reason: 'All checks verified for this synthetic case.' };
      const responses = await Promise.all([post(path, body), post(path, body)]);
      expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
      const accepted = responses.find(({ status }) => status === 201);
      expect(workflowSummarySchema.parse(await accepted?.json())).toMatchObject({
        state: 'COMPLETED', aiRecommendation: 'APPROVE',
        humanReview: { decision: 'APPROVE', reviewerId: 'synthetic-assessment-reviewer', reason: body.reason, timestamp: expect.any(String) },
      });
      expect(database.prepare('SELECT count(*) AS total FROM human_reviews').get()?.total).toBe(1);
      expect(repository.trace(run.workflowRunId)?.events.filter(({ event }) => event === 'HUMAN_REVIEW_RECORDED')).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });
});
