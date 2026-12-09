import { z } from 'zod';
import { finding, defineAgent, recommendationResultSchema, reviewerIds, reviewResultSchema } from './agent.js';
import type { Agent, AgentOptions, RecommendationResult } from './agent.js';
import { mockAiProvider, reasoningSchema } from './ai-provider.js';
import type { AiProvider } from './ai-provider.js';

export const recommendationInputSchema = z.strictObject({
  caseId: z.uuid(),
  workflowRunId: z.uuid(),
  reviews: z.array(z.unknown()).max(12),
});

export type RecommendationInput = z.infer<typeof recommendationInputSchema>;

const passCode = { documents: 'DOCUMENTS_COMPLETE', identity: 'IDENTITY_CONSISTENT', risk: 'RISK_CHECKS_CLEAR' };

export function createRecommendationAgent(
  options: AgentOptions & { provider?: AiProvider } = {},
): Agent<RecommendationInput, RecommendationResult> {
  return defineAgent({
    id: 'recommendation',
    name: 'Recommendation Agent',
    goal: 'Recommend an outcome supported by completed synthetic checks.',
    responsibility: 'Validate the three reviewer outputs and cite evidence for a recommendation.',
  }, { input: recommendationInputSchema, output: recommendationResultSchema }, async (input) => {
    const validated = input.reviews.map((review) => reviewResultSchema.safeParse(review));
    const reviews = validated.flatMap((review) => review.success ? [review.data] : []);
    const incomplete = validated.some((review) => !review.success);
    const findings = incomplete ? [
      finding('INVALID_REVIEW_OUTPUT', 'At least one reviewer output could not be validated.', 'MEDIUM', {
        source: 'review_outputs', reference: 'reviews', detail: 'An output was missing required structured information.',
      }),
    ] : [];
    const findingReferences: RecommendationResult['findingReferences'] = [];
    let allChecksPassed = !incomplete;

    for (const agentId of reviewerIds) {
      const outputs = reviews.filter((result) => result.agentId === agentId);
      const result = outputs[0];
      if (outputs.length !== 1 || !result || result.status !== 'SUCCEEDED' ||
        result.caseId !== input.caseId || result.workflowRunId !== input.workflowRunId) {
        allChecksPassed = false;
        findings.push(finding('REVIEW_UNAVAILABLE', 'A unique successful result is required from this reviewer.', 'MEDIUM', {
          source: 'review_outputs', reference: agentId,
          detail: result?.error?.code ?? 'The output is missing, duplicated, skipped, or from another case or run.',
        }));
        continue;
      }

      const passed = result.riskLevel === 'LOW' && result.findings.length === 1 &&
        result.findings[0].code === passCode[agentId] && result.findings[0].riskLevel === 'LOW';
      for (const [findingIndex, item] of result.findings.entries()) {
        findingReferences.push({ agentId, findingIndex, code: item.code });
        findings.push(finding(item.code, item.summary, item.riskLevel, ...item.evidence));
      }
      if (!passed) {
        allChecksPassed = false;
        findings.push(finding('REVIEW_EXCEPTION', 'This reviewer did not establish a clean pass.', 'MEDIUM', {
          source: 'review_outputs', reference: agentId, detail: 'The output contains an exception or lacks a positive completion finding.',
        }));
      }
    }

    const recommendation = allChecksPassed ? 'APPROVE' : 'MANUAL_REVIEW';
    let simulatedReasoning: RecommendationResult['simulatedReasoning'] = null;
    try {
      const summary = await (options.provider ?? mockAiProvider).summarize({
        recommendation, findingCodes: findings.map(({ code }) => code),
      });
      simulatedReasoning = reasoningSchema.parse(summary);
    } catch {
      // Optional narrative is independent of the evidence-based recommendation.
    }
    return { recommendation, findings, findingReferences, simulatedReasoning };
  }, { recommendation: 'MANUAL_REVIEW', findingReferences: [], simulatedReasoning: null }, options);
}
