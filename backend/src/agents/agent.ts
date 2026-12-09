import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { agentResultSchema, recommendationSchema, riskLevelSchema } from '@onboarding/shared';
import type { AgentFinding, AgentResult } from '@onboarding/shared';
import { reasoningSchema } from './ai-provider.js';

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

export const reviewerIds = ['documents', 'identity', 'risk'] as const;
export type ReviewerId = (typeof reviewerIds)[number];

export const reviewResultSchema = agentResultSchema.safeExtend({
  agentId: z.enum(reviewerIds),
  caseId: z.uuid().nullable(),
  workflowRunId: z.uuid().nullable(),
  riskLevel: riskLevelSchema.nullable(),
}).superRefine((result, context) => {
  if (result.status === 'SUCCEEDED' && (
    !result.caseId || !result.workflowRunId || !result.riskLevel || result.findings.length === 0 ||
    result.findings.some(({ evidence }) => evidence.length === 0)
  )) {
    context.addIssue({ code: 'custom', message: 'Successful review results require provenance, risk, findings, and evidence.' });
  }
});

export const recommendationResultSchema = agentResultSchema.safeExtend({
  agentId: z.literal('recommendation'),
  recommendation: recommendationSchema,
  findingReferences: z.array(z.strictObject({
    agentId: z.enum(reviewerIds),
    findingIndex: z.number().int().nonnegative(),
    code: z.string().min(1),
  })),
  simulatedReasoning: reasoningSchema.nullable(),
});

export type ReviewResult = z.infer<typeof reviewResultSchema>;
export type RecommendationResult = z.infer<typeof recommendationResultSchema>;

export function finding(
  code: string,
  summary: string,
  riskLevel: AgentFinding['riskLevel'],
  ...evidence: AgentFinding['evidence']
): AgentFinding {
  return { code, summary, riskLevel, evidence };
}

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
