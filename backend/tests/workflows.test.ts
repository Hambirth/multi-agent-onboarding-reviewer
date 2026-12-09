import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executionTraceSchema, workflowSummarySchema } from '@onboarding/shared';
import { createApp } from '../src/app.js';
import { createRecommendationAgent } from '../src/agents/recommendation.js';
import type { RecommendationInput } from '../src/agents/recommendation.js';
import { createIdentityConsistencyAgent } from '../src/agents/identity-consistency.js';
import { createRiskIndicatorAgent } from '../src/agents/risk-indicator.js';
import { WorkflowRepository } from '../src/database/workflows.js';
import { openDatabase } from '../src/database/sqlite.js';
import { seedDatabase } from '../src/database/seed.js';
import { createSupervisor } from '../src/orchestrator/supervisor.js';

const id = (index: number) => `00000000-0000-4000-8000-00000000000${index}`;
const settings = { timeoutMs: 50, backoffMs: 1 };

describe('Workflow supervisor', () => {
  let database: DatabaseSync;
  let repository: WorkflowRepository;

  beforeEach(() => {
    database = openDatabase(':memory:');
    seedDatabase(database);
    repository = new WorkflowRepository(database);
  });

  afterEach(() => database.close());

  it('starts reviewers in parallel, then saves a recommendation for human review', async () => {
    const workflow = await createSupervisor(database, settings).run(id(1));
    expect(workflow).toMatchObject({
      state: 'AWAITING_HUMAN_REVIEW', recommendation: 'APPROVE', autonomyMode: 'HUMAN_APPROVAL_REQUIRED',
    });
    expect(workflow.startedAt).toBeTruthy();
    expect(workflow.finishedAt).toBeTruthy();
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    expect(trace.results).toHaveLength(4);
    expect(trace.events.filter(({ event }) => event === 'STATE_CHANGED').map(({ status }) => status)).toEqual([
      'PENDING', 'RUNNING', 'ANALYSIS_COMPLETE', 'AWAITING_HUMAN_REVIEW',
    ]);
    const execution = trace.events.filter(({ event }) => event.startsWith('ATTEMPT'));
    expect(execution.slice(0, 3).map(({ event }) => event)).toEqual(Array(3).fill('ATTEMPT_STARTED'));
    expect(execution.at(-2)?.agentName).toBe('Recommendation Agent');
    expect(trace.events.filter(({ event }) => event === 'RESULT_SAVED').map(({ resultId }) => resultId))
      .toEqual(trace.results.map(({ resultId }) => resultId));
    const audit = JSON.stringify(trace.events);
    expect(audit).not.toMatch(/Avery|SYNTH-IDENTITY|example\.test/);
  });

  it('hands the recommender the validated outputs only after the last required reviewer finishes', async () => {
    const identity = createIdentityConsistencyAgent();
    const recommendation = createRecommendationAgent();
    let release = () => {};
    let signalStarted = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const recommend = vi.fn(async (input: RecommendationInput, signal: AbortSignal) => {
      expect(signal.aborted).toBe(false);
      expect(repository.trace(input.workflowRunId)?.results).toHaveLength(3);
      return recommendation.execute(input);
    });
    const supervisor = createSupervisor(database, {
      timeoutMs: 1000,
      reviewers: { identity: { name: identity.name, async execute(input) {
        signalStarted();
        await hold;
        return identity.execute(input);
      } } },
      recommender: { name: recommendation.name, execute: recommend },
    });

    const pending = supervisor.run(id(1), { autonomyMode: 'EXCEPTION_ONLY' });
    let workflow: Awaited<typeof pending>;
    try {
      await started;
      expect(recommend).not.toHaveBeenCalled();
    } finally {
      release();
      workflow = await pending;
    }
    expect(workflow).toMatchObject({ state: 'COMPLETED', recommendation: 'APPROVE' });
    expect(recommend).toHaveBeenCalledExactlyOnceWith({
      caseId: id(1), workflowRunId: workflow.workflowRunId, reviews: [
        expect.objectContaining({ agentId: 'documents', status: 'SUCCEEDED', findings: [expect.objectContaining({ code: 'DOCUMENTS_COMPLETE' })] }),
        expect.objectContaining({ agentId: 'identity', status: 'SUCCEEDED', findings: [expect.objectContaining({ code: 'IDENTITY_CONSISTENT' })] }),
        expect.objectContaining({ agentId: 'risk', status: 'SUCCEEDED', findings: [expect.objectContaining({ code: 'RISK_CHECKS_CLEAR' })] }),
      ],
    }, expect.any(AbortSignal));
  });

  it('finalizes terminal agent failures safely and preserves the other results', async () => {
    const workflow = await createSupervisor(database, settings).run(id(1), {
      simulation: { agentId: 'risk', mode: 'FAILURE' },
    });
    expect(workflow).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW' });
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    expect(trace.results).toHaveLength(3);
    expect(trace.events.filter(({ event }) => event === 'STATE_CHANGED').map(({ status }) => status))
      .toEqual(['PENDING', 'RUNNING', 'FAILED', 'AWAITING_HUMAN_REVIEW']);
    expect(trace.results.filter(({ status }) => status === 'SUCCEEDED')).toHaveLength(2);
    expect(trace.results.find(({ status }) => status === 'FAILED')?.error?.code).toBe('SIMULATED_FAILURE');
    expect(trace.events.filter(({ event }) => event === 'RETRY_SCHEDULED')).toHaveLength(0);
    expect(trace.events.some(({ agentName }) => agentName === 'Recommendation Agent')).toBe(false);
  });

  it.each([
    ['MALFORMED_OUTPUT', 'INVALID_OUTPUT'],
    ['TRANSIENT_FAILURE', 'TRANSIENT_FAILURE'],
  ] as const)('recovers from %s after at most two retries', async (mode, reason) => {
    const workflow = await createSupervisor(database, settings).run(id(1), {
      simulation: { agentId: 'identity', mode, attempts: 2 },
    });
    expect(workflow).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', recommendation: 'APPROVE' });
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    const retries = trace.events.filter(({ event }) => event === 'RETRY_SCHEDULED');
    expect(retries.map(({ attempt, reason: actual }) => [attempt, actual])).toEqual([[1, reason], [2, reason]]);
    expect(trace.events.find(({ event, agentName }) => event === 'RESULT_SAVED' && agentName === 'Identity Consistency Agent')?.attempt).toBe(3);
  });

  it('retries a transient error returned by the agent itself and persists only the successful result', async () => {
    const risk = createRiskIndicatorAgent();
    const execute = vi.fn<typeof risk.execute>()
      .mockResolvedValueOnce({
        agentId: 'risk', agentName: risk.name, caseId: null, workflowRunId: null, riskLevel: null,
        status: 'FAILED', findings: [], evidence: [], durationMs: 1,
        error: { code: 'TRANSIENT_FAILURE', message: 'Synthetic upstream failure.' },
      }).mockImplementation((input) => risk.execute(input));
    const workflow = await createSupervisor(database, {
      ...settings, reviewers: { risk: { name: risk.name, execute } },
    }).run(id(1), { autonomyMode: 'EXCEPTION_ONLY' });
    expect(workflow).toMatchObject({ state: 'COMPLETED', recommendation: 'APPROVE' });
    expect(execute).toHaveBeenCalledTimes(2);
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    expect(trace.events.filter(({ event, agentName }) => event === 'RETRY_SCHEDULED' && agentName === risk.name))
      .toMatchObject([{ attempt: 1, reason: 'TRANSIENT_FAILURE' }]);
    expect(trace.results.filter(({ agentName }) => agentName === risk.name)).toMatchObject([
      { status: 'SUCCEEDED', findings: [{ code: 'RISK_CHECKS_CLEAR' }] },
    ]);
  });

  it('aborts exhausted attempts and discards valid results arriving after their deadline', async () => {
    const risk = createRiskIndicatorAgent();
    const late: (() => Promise<void>)[] = [];
    const signals: AbortSignal[] = [];
    const supervisor = createSupervisor(database, {
      ...settings,
      reviewers: { risk: { name: risk.name, execute(input, signal) {
        signals.push(signal);
        return new Promise((resolve) => { late.push(async () => resolve(await risk.execute(input))); });
      } } },
    });
    const workflow = await supervisor.run(id(1), { autonomyMode: 'EXCEPTION_ONLY' });
    expect(workflow).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW' });
    expect(signals).toHaveLength(3);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    expect(trace.results.filter(({ agentName }) => agentName === risk.name)).toMatchObject([
      { status: 'FAILED', error: { code: 'TIMEOUT' } },
    ]);
    expect(trace.results.filter(({ status }) => status === 'SUCCEEDED').map(({ agentName }) => agentName).sort())
      .toEqual(['Document Completeness Agent', 'Identity Consistency Agent']);
    await Promise.all(late.map((resolve) => resolve()));
    await setImmediate();
    expect(repository.trace(workflow.workflowRunId)).toEqual(trace);
  });

  it.each([
    ['TIMEOUT', 'TIMEOUT'],
    ['MALFORMED_OUTPUT', 'INVALID_OUTPUT'],
  ] as const)('stops after three total attempts when %s persists', async (mode, reason) => {
    const workflow = await createSupervisor(database, settings).run(id(1), {
      simulation: { agentId: 'documents', mode },
    });
    expect(workflow).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW' });
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    const attempts = trace.events.filter(({ event, agentName }) => event === 'ATTEMPT_FINISHED' && agentName === 'Document Completeness Agent');
    expect(attempts.map((event) => [event.attempt, event.reason])).toEqual([[1, reason], [2, reason], [3, reason]]);
    expect(trace.events.filter(({ event }) => event === 'RETRY_SCHEDULED')).toHaveLength(2);
    expect(trace.results.filter(({ status }) => status === 'SUCCEEDED')).toHaveLength(2);
  });

  it('contains thrown exceptions and never permits stale or repeated finalization', async () => {
    const supervisor = createSupervisor(database, {
      ...settings,
      reviewers: { risk: { name: 'Risk Indicator Agent', async execute() { throw new Error('private detail'); } } },
    });
    const workflow = await supervisor.run(id(1));
    expect(workflow.state).toBe('AWAITING_HUMAN_REVIEW');
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    expect(trace.results.find(({ status }) => status === 'FAILED')?.error?.code).toBe('AGENT_EXCEPTION');
    expect(trace.events.filter(({ event, agentName }) => event === 'ATTEMPT_FINISHED' && agentName === 'Risk Indicator Agent')
      .map(({ attempt, status, reason }) => [attempt, status, reason])).toEqual([
      [1, 'FAILED', 'AGENT_EXCEPTION'], [2, 'FAILED', 'AGENT_EXCEPTION'], [3, 'FAILED', 'AGENT_EXCEPTION'],
    ]);
    expect(JSON.stringify(trace)).not.toContain('private detail');

    const stale = { ...workflow, state: 'RUNNING' } as const;
    expect(() => repository.transition(stale, 'FAILED')).toThrow(/already changed/);
    expect(() => repository.transition(workflow, 'FAILED')).toThrow(/Invalid workflow transition/);
  });

  it('independently guards an unsafe approval without retrying business findings', async () => {
    const real = createRecommendationAgent();
    const supervisor = createSupervisor(database, {
      ...settings,
      recommender: { name: real.name, async execute(input) {
        return { ...await real.execute(input), recommendation: 'APPROVE' };
      } },
    });
    const workflow = await supervisor.run(id(5), { autonomyMode: 'EXCEPTION_ONLY' });
    expect(workflow).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW' });
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    expect(trace.events.some(({ event }) => event === 'RECOMMENDATION_GUARDED')).toBe(true);
    expect(trace.events.some(({ event }) => event === 'RETRY_SCHEDULED')).toBe(false);
  });

  it('treats an approval missing source references as malformed and fails safely on exhaustion', async () => {
    const real = createRecommendationAgent();
    const supervisor = createSupervisor(database, {
      ...settings, recommender: { name: real.name, async execute(input) {
        return { ...await real.execute(input), findingReferences: [] };
      } },
    });
    const workflow = await supervisor.run(id(1));
    expect(workflow).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW' });
    const trace = executionTraceSchema.parse(repository.trace(workflow.workflowRunId));
    expect(trace.results).toHaveLength(4);
    expect(trace.results.at(-1)?.error?.code).toBe('INVALID_OUTPUT');
    expect(trace.events.filter(({ event }) => event === 'RETRY_SCHEDULED')).toHaveLength(2);
  });

  it('serves review creation, workflow status and the persisted trace through HTTP', async () => {
    const server = createApp(database).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const request = (caseId: string, body: object) => fetch(`${origin}/api/cases/${caseId}/review`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const created = await request(id(1), { simulation: { agentId: 'risk', mode: 'FAILURE' } });
      expect(created.status).toBe(201);
      const run = workflowSummarySchema.parse(await created.json());
      expect(run).toMatchObject({ state: 'AWAITING_HUMAN_REVIEW', recommendation: 'MANUAL_REVIEW' });
      const location = created.headers.get('location');
      expect(location).toBe(`/api/workflows/${run.workflowRunId}`);

      const summary = await fetch(origin + location);
      expect(summary.status).toBe(200);
      expect(workflowSummarySchema.parse(await summary.json())).toEqual(run);
      const trace = await fetch(`${origin}${location}/trace`);
      expect(trace.status).toBe(200);
      expect(executionTraceSchema.parse(await trace.json()).results).toHaveLength(3);

      expect((await request(id(9), {})).status).toBe(404);
      expect((await request(id(1), { simulation: { agentId: 'risk', mode: 'TIMEOUT', attempts: 4 } })).status).toBe(400);
      expect((await fetch(`${origin}/api/workflows/unknown`)).status).toBe(404);
      expect((await fetch(`${origin}/api/workflows/unknown/trace`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });
});
