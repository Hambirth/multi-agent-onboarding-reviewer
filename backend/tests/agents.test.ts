import { describe, expect, it } from 'vitest';
import type { AgentInput } from '@onboarding/shared';
import { createDocumentCompletenessAgent } from '../src/agents/document-completeness.js';
import { createIdentityConsistencyAgent } from '../src/agents/identity-consistency.js';
import { createRiskIndicatorAgent } from '../src/agents/risk-indicator.js';
import { createRecommendationAgent } from '../src/agents/recommendation.js';
import { sampleCases } from '../src/database/sample-cases.js';

const now = () => new Date('2026-12-09T00:00:00.000Z');
const documents = createDocumentCompletenessAgent({ now });
const identity = createIdentityConsistencyAgent();
const risk = createRiskIndicatorAgent();
const recommendation = createRecommendationAgent();

function input(index: number): AgentInput {
  return {
    workflowRunId: '00000000-0000-4000-8000-000000000080',
    autonomyMode: 'HUMAN_APPROVAL_REQUIRED',
    onboardingCase: {
      ...sampleCases[index],
      id: `00000000-0000-4000-8000-00000000000${index + 1}`,
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
    },
  };
}

function review(caseInput: AgentInput) {
  return Promise.all([documents.execute(caseInput), identity.execute(caseInput), risk.execute(caseInput)]);
}

function recommendationInput(caseInput: AgentInput, reviews: unknown[]) {
  return { caseId: caseInput.onboardingCase.id, workflowRunId: caseInput.workflowRunId, reviews };
}

describe('Synthetic onboarding agents', () => {
  it('finds missing and expired documents using the injected date and cites evidence', async () => {
    const caseInput = input(1);
    caseInput.onboardingCase.documents = [{ ...caseInput.onboardingCase.documents[0], expiresOn: '2026-12-08' }];
    const result = await documents.execute(caseInput);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.findings.map(({ code }) => code)).toEqual([
      'DOCUMENT_MISSING', 'DOCUMENT_MISSING', 'DOCUMENT_EXPIRED',
    ]);
    expect(result.evidence.map(({ reference }) => reference)).toContain('SYNTH-IDENTITY-2');
    expect(result).not.toHaveProperty('recommendation');
  });

  it('normalizes names and addresses and identifies mismatched and absent document claims', async () => {
    const normalized = input(0);
    normalized.onboardingCase.customer = { ...normalized.onboardingCase.customer, fullName: '  AVERY   example  ' };
    normalized.onboardingCase.address = { ...normalized.onboardingCase.address, city: 'example  CITY' };
    expect((await identity.execute(normalized)).findings[0].code).toBe('IDENTITY_CONSISTENT');

    const mismatch = await identity.execute(input(2));
    expect(mismatch.findings.map(({ code }) => code)).toContain('DECLARED_NAME_MISMATCH');
    const missing = await identity.execute(input(1));
    expect(missing.findings.map(({ code }) => code)).toContain('IDENTITY_EVIDENCE_MISSING');

    const wrongDate = input(0);
    wrongDate.onboardingCase.identity = { ...wrongDate.onboardingCase.identity, dateOfBirth: '1990-04-13' };
    expect((await identity.execute(wrongDate)).findings[0].code).toBe('IDENTITY_MISMATCH');
  });

  it('reports all risk levels and identifies missing and conflicting funding evidence', async () => {
    expect((await risk.execute(input(0))).riskLevel).toBe('LOW');
    expect(await risk.execute(input(3))).toMatchObject({
      riskLevel: 'MEDIUM', findings: [{ code: 'SYNTHETIC_PEP' }],
    });
    expect(await risk.execute(input(4))).toMatchObject({
      riskLevel: 'HIGH', findings: [{ code: 'POTENTIAL_SANCTIONS_MATCH' }],
    });
    const missing = input(0);
    missing.onboardingCase.sourceOfFunds = null;
    expect((await risk.execute(missing)).findings[0].code).toBe('FUNDS_INFORMATION_MISSING');
    const mismatch = input(0);
    mismatch.onboardingCase.sourceOfFunds = { category: 'SAVINGS', description: 'Synthetic savings.' };
    expect((await risk.execute(mismatch)).findings[0].code).toBe('FUNDS_CATEGORY_MISMATCH');
  });

  it.each([
    [0, 'APPROVE', 'DOCUMENTS_COMPLETE'],
    [1, 'MANUAL_REVIEW', 'DOCUMENT_MISSING'],
    [2, 'MANUAL_REVIEW', 'DECLARED_NAME_MISMATCH'],
    [3, 'MANUAL_REVIEW', 'SYNTHETIC_PEP'],
    [4, 'MANUAL_REVIEW', 'POTENTIAL_SANCTIONS_MATCH'],
  ] as const)('reviews fixture %i with %s', async (index, expected, code) => {
    const caseInput = input(index);
    const result = await recommendation.execute(recommendationInput(caseInput, await review(caseInput)));
    expect(result.status).toBe('SUCCEEDED');
    expect(result.recommendation).toBe(expected);
    expect(result.findingReferences.map((reference) => reference.code)).toContain(code);
    expect(result.simulatedReasoning?.provider).toBe('mock');
  });

  it('routes failed, incomplete, duplicate, malformed, and cross-case reviews to manual review', async () => {
    const caseInput = input(0);
    const [documentResult, identityResult, riskResult] = await review(caseInput);
    const failed = await createRiskIndicatorAgent({ simulateFailure: true }).execute(caseInput);
    expect(failed).toMatchObject({ status: 'FAILED', error: { code: 'SIMULATED_FAILURE' } });
    for (const results of [
      [documentResult, identityResult, failed],
      [documentResult, identityResult],
      [documentResult, identityResult, riskResult, documentResult],
      [documentResult, identityResult, { ...riskResult, findings: [] }],
      [documentResult, identityResult, { ...riskResult, caseId: input(1).onboardingCase.id }],
    ]) {
      expect((await recommendation.execute(recommendationInput(caseInput, results))).recommendation).toBe('MANUAL_REVIEW');
    }
  });

  it('keeps provider errors separate from deterministic decisions and supports recommendation failure simulation', async () => {
    const caseInput = input(0);
    const payload = recommendationInput(caseInput, await review(caseInput));
    const unavailable = createRecommendationAgent({
      provider: { async summarize() { throw new Error('Synthetic provider unavailable'); } },
    });
    expect(await unavailable.execute(payload)).toMatchObject({
      status: 'SUCCEEDED', recommendation: 'APPROVE', simulatedReasoning: null,
    });
    expect(await createRecommendationAgent({ simulateFailure: true }).execute(payload)).toMatchObject({
      status: 'FAILED', recommendation: 'MANUAL_REVIEW', error: { code: 'SIMULATED_FAILURE' },
    });
  });
});
