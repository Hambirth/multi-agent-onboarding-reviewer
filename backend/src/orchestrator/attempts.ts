import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { AgentResult, WorkflowSummary } from '@onboarding/shared';
import type { WorkflowRepository } from '../database/workflows.js';
import { reviewerIds } from '../agents/agent.js';

const maxAttempts = 3;
export const simulationSchema = z.strictObject({
  agentId: z.enum([...reviewerIds, 'recommendation']),
  mode: z.enum(['FAILURE', 'TRANSIENT_FAILURE', 'MALFORMED_OUTPUT', 'TIMEOUT']),
  attempts: z.number().int().min(1).max(maxAttempts).default(maxAttempts),
});
export type Simulation = z.infer<typeof simulationSchema>;

export interface WorkflowAgent<Input> {
  readonly name: string;
  execute(input: Input, signal: AbortSignal): Promise<unknown>;
}

interface AttemptOptions<Output extends AgentResult> {
  schema: z.ZodType<Output>;
  valid: (result: Output) => boolean;
  simulation?: Simulation;
  timeoutMs: number;
  backoffMs: number;
}

type AttemptOutcome<Output extends AgentResult> =
  | { result: Output; attempt: number }
  | { failure: AgentResult; attempt: number };

class AttemptTimeout extends Error {}

async function withTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AttemptTimeout());
          controller.abort();
        }, timeoutMs);
      }),
      Promise.resolve().then(() => operation(controller.signal)),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const messages = {
  TIMEOUT: 'The agent exceeded its attempt timeout.',
  INVALID_OUTPUT: 'The agent returned incomplete or invalid structured output.',
  AGENT_EXCEPTION: 'The agent raised an execution exception.',
  AGENT_FAILED: 'The agent reported a failed or skipped execution.',
  TRANSIENT_FAILURE: 'The agent reported a retryable failure.',
  SIMULATED_FAILURE: 'A terminal failure was requested for this synthetic workflow.',
} as const;
type FailureCode = keyof typeof messages;

export async function executeWithRetry<Input, Output extends AgentResult>(
  repository: WorkflowRepository,
  workflow: WorkflowSummary,
  agent: WorkflowAgent<Input>,
  input: Input,
  options: AttemptOptions<Output>,
): Promise<AttemptOutcome<Output>> {
  const agentName = agent.name;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const started = performance.now();
    repository.record(workflow, { event: 'ATTEMPT_STARTED', status: 'RUNNING', agentName, attempt });
    let reason: FailureCode = 'AGENT_EXCEPTION';
    let success: Output | undefined;
    try {
      const simulation = options.simulation;
      const mode = simulation && attempt <= simulation.attempts ? simulation.mode : undefined;
      const raw = await withTimeout(async (signal) => {
        if (mode === 'FAILURE' || mode === 'TRANSIENT_FAILURE') return null;
        if (mode === 'MALFORMED_OUTPUT') return { status: 'SUCCEEDED' };
        if (mode === 'TIMEOUT') return delay(options.timeoutMs * 2, null, { signal });
        return agent.execute(input, signal);
      }, options.timeoutMs);
      const parsed = options.schema.safeParse(raw);
      if (mode === 'FAILURE') reason = 'SIMULATED_FAILURE';
      else if (mode === 'TRANSIENT_FAILURE') reason = 'TRANSIENT_FAILURE';
      else if (!parsed.success || !options.valid(parsed.data)) reason = 'INVALID_OUTPUT';
      else if (parsed.data.status === 'SUCCEEDED') success = parsed.data;
      else {
        reason = parsed.data.error?.code === 'TRANSIENT_FAILURE' ? 'TRANSIENT_FAILURE' : 'AGENT_FAILED';
      }
    } catch (error) {
      reason = error instanceof AttemptTimeout ? 'TIMEOUT' : 'AGENT_EXCEPTION';
    }

    const durationMs = Math.round(performance.now() - started);
    if (success) {
      repository.record(workflow, { event: 'ATTEMPT_FINISHED', status: 'SUCCEEDED', agentName, attempt, durationMs });
      return { result: success, attempt };
    }
    repository.record(workflow, { event: 'ATTEMPT_FINISHED', status: 'FAILED', agentName, attempt, durationMs, reason });
    if (attempt === maxAttempts || reason === 'SIMULATED_FAILURE' || reason === 'AGENT_FAILED') {
      return {
        attempt,
        failure: { agentName, status: 'FAILED', findings: [], evidence: [], durationMs, error: { code: reason, message: messages[reason] } },
      };
    }

    repository.record(workflow, { event: 'RETRY_SCHEDULED', status: 'RETRYING', agentName, attempt, reason });
    await delay(options.backoffMs * 2 ** (attempt - 1));
  }
  throw new Error('Agent attempt loop ended without a result.');
}
