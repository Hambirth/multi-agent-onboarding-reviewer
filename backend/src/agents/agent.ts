import { performance } from 'node:perf_hooks';
import type { z } from 'zod';
import type { AgentResult } from '@onboarding/shared';

export interface Agent<Input, Output extends AgentResult> {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly responsibility: string;
  execute(input: Input): Promise<Output>;
}

export interface AgentOptions {
  simulateFailure?: boolean;
}

export { finding, reviewerIds, recommendationResultSchema, reviewResultSchema } from '../policies/review-contracts.js';
export type { RecommendationResult, ReviewerId, ReviewResult } from '../policies/review-contracts.js';

type Outcome = Pick<AgentResult, 'findings'>;
type Metadata<Input, Output extends AgentResult> = Omit<Agent<Input, Output>, 'execute'>;

export function defineAgent<Input, Output extends AgentResult, Details extends Outcome>(
  metadata: Metadata<Input, Output>,
  schemas: { input: z.ZodType<Input>; output: z.ZodType<Output> },
  evaluate: (input: Input) => Details | Promise<Details>,
  failureDetails: Omit<Details, 'findings'>,
  options: AgentOptions,
): Agent<Input, Output> {
  return {
    ...metadata,
    async execute(input) {
      const start = performance.now();
      const durationMs = () => Math.round(performance.now() - start);
      const identity = { agentId: metadata.id, agentName: metadata.name };
      let error = { code: 'INVALID_INPUT', message: 'Input did not match the agent contract.' };

      try {
        const parsed = schemas.input.safeParse(input);
        if (parsed.success) {
          error = options.simulateFailure
            ? { code: 'SIMULATED_FAILURE', message: 'Agent failure was requested for testing.' }
            : { code: 'EXECUTION_FAILED', message: 'Agent execution did not produce a valid result.' };
          if (!options.simulateFailure) {
            const outcome = await evaluate(parsed.data);
            return schemas.output.parse({
              ...outcome, ...identity, status: 'SUCCEEDED', durationMs: durationMs(),
              evidence: outcome.findings.flatMap((item) => item.evidence),
            });
          }
        }
      } catch {
        // Keep internal errors out of agent results.
      }

      return schemas.output.parse({
        ...failureDetails, ...identity, status: 'FAILED', durationMs: durationMs(),
        findings: [], evidence: [], error,
      });
    },
  };
}
