import type { AgentFinding } from '@onboarding/shared';
import { finding } from './agent.js';
import type { AgentOptions } from './agent.js';
import { defineReviewer, normalize } from './reviewer.js';

export function createRiskIndicatorAgent(options: AgentOptions = {}) {
  return defineReviewer({
    id: 'risk',
    name: 'Risk Indicator Agent',
    goal: 'Surface synthetic screening and funding indicators for review.',
    responsibility: 'Assess synthetic PEP and sanctions flags and compare declared funding to document evidence.',
  }, ({ syntheticScreening, sourceOfFunds, documents }) => {
    const findings: AgentFinding[] = [];
    const screeningEvidence = {
      source: 'synthetic_screening', reference: 'syntheticScreening',
      detail: `PEP: ${syntheticScreening.pep}; sanctions: ${syntheticScreening.sanctions}.`,
    };

    if (syntheticScreening.pep === 'INDICATOR') {
      findings.push(finding('SYNTHETIC_PEP', 'Synthetic PEP indicator requires human review.', 'MEDIUM', screeningEvidence));
    }
    if (syntheticScreening.sanctions === 'POTENTIAL_MATCH') {
      findings.push(finding('POTENTIAL_SANCTIONS_MATCH', 'Potential synthetic sanctions match requires human review.', 'HIGH', screeningEvidence));
    }

    const funding = documents.filter(({ kind, claims }) => kind === 'SOURCE_OF_FUNDS' && claims?.sourceOfFundsCategory);
    if (!sourceOfFunds || funding.length === 0) {
      findings.push(finding('FUNDS_INFORMATION_MISSING', 'The funding declaration or its supporting claims are missing.', 'MEDIUM', {
        source: 'onboarding_case', reference: 'sourceOfFunds', detail: 'A declaration and a source-of-funds document claim are both required.',
      }));
    }
    if (sourceOfFunds) {
      for (const { reference, claims } of funding) {
        if (normalize(claims?.sourceOfFundsCategory ?? '') !== normalize(sourceOfFunds.category)) {
          findings.push(finding('FUNDS_CATEGORY_MISMATCH', 'A funding document conflicts with the declared source.', 'MEDIUM', {
            source: 'document', reference, detail: 'The documented and declared funding categories differ.',
          }));
        }
      }
    }

    return findings.length > 0 ? findings : [
      finding('RISK_CHECKS_CLEAR', 'Synthetic screening shows no elevated indicators and funding evidence is consistent.', 'LOW',
        screeningEvidence, ...funding.map(({ reference }) => ({
          source: 'document', reference, detail: 'The documented funding category matches the declaration.',
        }))),
    ];
  }, options);
}
