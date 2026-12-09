import { z } from 'zod';
import type { AgentFinding } from '@onboarding/shared';
import { agentResultSchema, recommendationSchema, riskLevelSchema } from '@onboarding/shared';

export const reasoningSchema = z.strictObject({
  provider: z.string().min(1),
  summary: z.string().min(1),
});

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
