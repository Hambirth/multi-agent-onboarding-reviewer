import { agentInputSchema } from '@onboarding/shared';
import type { AgentFinding, AgentInput, OnboardingCase } from '@onboarding/shared';
import { defineAgent, reviewResultSchema } from './agent.js';
import type { Agent, AgentOptions, ReviewerId, ReviewResult } from './agent.js';

export function defineReviewer(
  metadata: Omit<Agent<AgentInput, ReviewResult>, 'execute' | 'id'> & { id: ReviewerId },
  check: (onboardingCase: OnboardingCase) => AgentFinding[],
  options: AgentOptions,
): Agent<AgentInput, ReviewResult> {
  return defineAgent(
    metadata,
    { input: agentInputSchema, output: reviewResultSchema },
    ({ onboardingCase, workflowRunId }): Pick<ReviewResult, 'caseId' | 'workflowRunId' | 'findings' | 'riskLevel'> => {
      const findings = check(onboardingCase);
      const riskLevel = findings.some((item) => item.riskLevel === 'HIGH') ? 'HIGH'
        : findings.some((item) => item.riskLevel === 'MEDIUM') ? 'MEDIUM' : 'LOW';
      return { caseId: onboardingCase.id, workflowRunId, findings, riskLevel };
    },
    { caseId: null, workflowRunId: null, riskLevel: null },
    options,
  );
}

export function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}
