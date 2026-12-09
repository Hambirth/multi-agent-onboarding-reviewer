import { isDeepStrictEqual } from 'node:util';
import { policyDecisionSchema } from '@onboarding/shared';
import type { AutonomyMode, OnboardingCase, PolicyDecision } from '@onboarding/shared';
import { checkDocuments, checkIdentity, checkRisk } from './mandatory-checks.js';
import { recommendationResultSchema, reviewerIds, reviewResultSchema } from './review-contracts.js';
import type { RecommendationResult, ReviewerId, ReviewResult } from './review-contracts.js';

export const policyVersion = 'onboarding-autonomy-v2';

type PolicyReason = PolicyDecision['reasons'][number];

const expectedChecks = {
  documents: { code: 'DOCUMENTS_COMPLETE', exception: 'DOCUMENT_CHECK_EXCEPTION' },
  identity: { code: 'IDENTITY_CONSISTENT', exception: 'IDENTITY_CHECK_EXCEPTION' },
  risk: { code: 'RISK_CHECKS_CLEAR', exception: 'RISK_CHECK_EXCEPTION' },
} as const satisfies Record<ReviewerId, { code: string; exception: PolicyReason }>;

export function mandatoryCheckExceptions(onboardingCase: OnboardingCase, today: string): PolicyReason[] {
  const checks = {
    documents: checkDocuments(onboardingCase, today),
    identity: checkIdentity(onboardingCase),
    risk: checkRisk(onboardingCase),
  };
  return reviewerIds.flatMap((agentId) => {
    const findings = checks[agentId];
    const expected = expectedChecks[agentId];
    return findings.length === 1 && findings[0].code === expected.code && findings[0].riskLevel === 'LOW'
      ? [] : [expected.exception];
  });
}

export function hasCompleteRecommendation(result: RecommendationResult, reviews: ReviewResult[]): boolean {
  if (result.status !== 'SUCCEEDED') return false;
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

function matchesCleanFindings(result: RecommendationResult, reviews: ReviewResult[]): boolean {
  const requiredFindings = reviews.flatMap(({ findings }) => findings);
  return result.findings.length === requiredFindings.length &&
    requiredFindings.every((required) => result.findings.some((finding) => isDeepStrictEqual(finding, required)));
}

export function evaluateAutonomyPolicy(input: {
  autonomyMode: AutonomyMode;
  workflowRunId: string;
  onboardingCase: OnboardingCase;
  reviews: readonly unknown[];
  recommendation?: unknown;
  today: string;
}): PolicyDecision {
  const { autonomyMode, workflowRunId, onboardingCase } = input;
  const reasons = new Set<PolicyReason>();
  const reviews: ReviewResult[] = [];
  for (const candidate of input.reviews) {
    const parsed = reviewResultSchema.safeParse(candidate);
    if (!parsed.success || parsed.data.status !== 'SUCCEEDED' || parsed.data.caseId !== onboardingCase.id ||
      parsed.data.workflowRunId !== workflowRunId) {
      reasons.add('REQUIRED_REVIEW_UNAVAILABLE');
      continue;
    }
    reviews.push(parsed.data);
  }

  for (const reason of mandatoryCheckExceptions(onboardingCase, input.today)) reasons.add(reason);
  for (const agentId of reviewerIds) {
    const matches = reviews.filter((item) => item.agentId === agentId);
    const [result] = matches;
    const { code, exception } = expectedChecks[agentId];
    if (matches.length !== 1) reasons.add('REQUIRED_REVIEW_UNAVAILABLE');
    if (result && (result.riskLevel !== 'LOW' || result.findings.length !== 1 ||
      result.findings[0].code !== code || result.findings[0].riskLevel !== 'LOW')) {
      reasons.add(exception);
    }
  }

  const recommendation = recommendationResultSchema.safeParse(input.recommendation);
  if (!recommendation.success || recommendation.data.status !== 'SUCCEEDED') {
    reasons.add('RECOMMENDATION_UNAVAILABLE');
  } else {
    const elevatedFinding = recommendation.data.findings.some((item) => item.riskLevel !== 'LOW');
    const inconsistentCleanResult = reasons.size === 0 && !matchesCleanFindings(recommendation.data, reviews);
    if (!hasCompleteRecommendation(recommendation.data, reviews) ||
      inconsistentCleanResult || (elevatedFinding && recommendation.data.recommendation === 'APPROVE')) {
      reasons.add('RECOMMENDATION_INCONSISTENT');
    }
  }

  const humanApprovalAllowed = reasons.size === 0;
  const proposed = recommendation.success ? recommendation.data.recommendation : null;
  if (proposed && proposed !== 'APPROVE') reasons.add('RECOMMENDATION_NOT_APPROVE');
  if (autonomyMode === 'HUMAN_APPROVAL_REQUIRED') reasons.add('HUMAN_APPROVAL_REQUIRED');
  const automaticallyComplete = autonomyMode === 'EXCEPTION_ONLY' && humanApprovalAllowed && proposed === 'APPROVE';
  if (automaticallyComplete) reasons.add('ALL_AUTOMATIC_CHECKS_PASSED');

  return policyDecisionSchema.parse({
    version: policyVersion,
    autonomyMode,
    action: automaticallyComplete ? 'AUTO_COMPLETE' : 'HUMAN_REVIEW',
    humanApprovalAllowed,
    reasons: [...reasons],
  });
}
