import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { agentInputSchema, autonomyModeSchema } from '@onboarding/shared';
import type { AgentInput, WorkflowSummary } from '@onboarding/shared';
import {
  reviewerIds, recommendationResultSchema, reviewResultSchema,
} from '../agents/agent.js';
import type { RecommendationResult, ReviewerId, ReviewResult } from '../agents/agent.js';
import { createDocumentCompletenessAgent } from '../agents/document-completeness.js';
import { createIdentityConsistencyAgent } from '../agents/identity-consistency.js';
import { createRiskIndicatorAgent } from '../agents/risk-indicator.js';
import { createRecommendationAgent } from '../agents/recommendation.js';
import type { RecommendationInput } from '../agents/recommendation.js';
import { findCase } from '../database/cases.js';
import { WorkflowRepository } from '../database/workflows.js';
import { executeWithRetry, simulationSchema } from './attempts.js';
import type { WorkflowAgent } from './attempts.js';

export const startReviewSchema = z.strictObject({
  autonomyMode: autonomyModeSchema.default('HUMAN_APPROVAL_REQUIRED'),
  simulation: simulationSchema.optional(),
});

interface SupervisorOptions {
  reviewers?: Partial<Record<ReviewerId, WorkflowAgent<AgentInput>>>;
  recommender?: WorkflowAgent<RecommendationInput>;
  timeoutMs?: number;
  backoffMs?: number;
}

export class CaseNotFoundError extends Error {}

const cleanFinding: Record<ReviewerId, string> = {
  documents: 'DOCUMENTS_COMPLETE',
  identity: 'IDENTITY_CONSISTENT',
  risk: 'RISK_CHECKS_CLEAR',
};

function hasCleanReview(result: ReviewResult): boolean {
  const item = result.findings[0];
  return result.status === 'SUCCEEDED' && result.riskLevel === 'LOW' && result.findings.length === 1 &&
    item?.code === cleanFinding[result.agentId] && item.riskLevel === 'LOW' && item.evidence.length > 0;
}

function hasCompleteRecommendation(result: RecommendationResult, reviews: ReviewResult[]): boolean {
  if (result.status !== 'SUCCEEDED') return true;
  const expected = new Map<string, string>(reviews.flatMap((review) => review.findings.map((item, index) =>
    [`${review.agentId}:${index}`, item.code] as const)));
  if (result.findings.length === 0 || result.findings.some((item) => item.evidence.length === 0)) return false;

  for (const { agentId, findingIndex, code } of result.findingReferences) {
    const key = `${agentId}:${findingIndex}`;
    if (expected.get(key) !== code) return false;
    expected.delete(key);
  }
  return expected.size === 0;
}

export function createSupervisor(database: DatabaseSync, options: SupervisorOptions = {}) {
  const repository = new WorkflowRepository(database);
  const reviewers = {
    documents: createDocumentCompletenessAgent(),
    identity: createIdentityConsistencyAgent(),
    risk: createRiskIndicatorAgent(),
    ...options.reviewers,
  };
  const recommender = options.recommender ?? createRecommendationAgent();
  const settings = {
    timeoutMs: z.number().int().min(1).max(10_000).parse(options.timeoutMs ?? 1000),
    backoffMs: z.number().int().min(1).max(250).parse(options.backoffMs ?? 25),
  };

  return {
    async run(caseId: string, request: z.input<typeof startReviewSchema> = {}): Promise<WorkflowSummary> {
      const { autonomyMode, simulation } = startReviewSchema.parse(request);
      const onboardingCase = findCase(database, caseId);
      if (!onboardingCase) throw new CaseNotFoundError('Onboarding case not found.');

      let workflow = repository.create(caseId, autonomyMode);
      const failure = (reason: string) => repository.transition(workflow, 'FAILED', { recommendation: 'MANUAL_REVIEW', reason });
      try {
        const input = agentInputSchema.parse({ workflowRunId: workflow.workflowRunId, onboardingCase, autonomyMode });
        workflow = repository.transition(workflow, 'RUNNING');

        const outcomes = await Promise.allSettled(reviewerIds.map(async (agentId) => {
          const agent = reviewers[agentId];
          const outcome = await executeWithRetry(repository, workflow, agent, input, {
            ...settings, simulation: simulation?.agentId === agentId ? simulation : undefined,
            schema: reviewResultSchema,
            valid: (result) => result.agentId === agentId && result.agentName === agent.name &&
              (result.status !== 'SUCCEEDED' || (result.caseId === caseId && result.workflowRunId === input.workflowRunId)),
          });
          repository.saveResult(workflow, 'result' in outcome ? outcome.result : outcome.failure, outcome.attempt);
          return outcome;
        }));

        const reviews = outcomes.flatMap((outcome) =>
          outcome.status === 'fulfilled' && 'result' in outcome.value ? [outcome.value.result] : []);
        if (reviews.length !== reviewerIds.length) return failure('REQUIRED_REVIEW_UNAVAILABLE');

        const recommendation = await executeWithRetry(repository, workflow, recommender, {
          caseId, workflowRunId: workflow.workflowRunId, reviews,
        }, {
          ...settings, simulation: simulation?.agentId === 'recommendation' ? simulation : undefined,
          schema: recommendationResultSchema,
          valid: (result) => result.agentName === recommender.name && hasCompleteRecommendation(result, reviews),
        });
        repository.saveResult(workflow, 'result' in recommendation ? recommendation.result : recommendation.failure, recommendation.attempt);
        if ('failure' in recommendation) return failure('RECOMMENDATION_UNAVAILABLE');

        const proposed = recommendation.result.recommendation;
        const materialException = !reviews.every(hasCleanReview) ||
          (proposed === 'APPROVE' && recommendation.result.findings.some((item) => item.riskLevel !== 'LOW'));
        const consolidated = materialException ? 'MANUAL_REVIEW' : proposed;
        if (consolidated !== proposed) {
          repository.record(workflow, {
            event: 'RECOMMENDATION_GUARDED', status: 'SUCCEEDED', agentName: recommender.name,
            attempt: recommendation.attempt, reason: 'MATERIAL_EXCEPTION',
          });
        }

        workflow = repository.transition(workflow, 'ANALYSIS_COMPLETE');
        return repository.transition(workflow, 'AWAITING_HUMAN_REVIEW', { recommendation: consolidated });
      } catch (error) {
        const saved = repository.get(workflow.workflowRunId);
        if (saved && (saved.state === 'PENDING' || saved.state === 'RUNNING' || saved.state === 'ANALYSIS_COMPLETE')) {
          workflow = saved;
          return failure('WORKFLOW_EXECUTION_ERROR');
        }
        throw error;
      }
    },
  };
}
