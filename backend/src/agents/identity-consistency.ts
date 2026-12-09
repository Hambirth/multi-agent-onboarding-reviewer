import type { AgentFinding, OnboardingCase } from '@onboarding/shared';
import { finding } from './agent.js';
import type { AgentOptions } from './agent.js';
import { defineReviewer, normalize } from './reviewer.js';

function normalizedAddress(address: OnboardingCase['address']): string {
  return JSON.stringify([address.line1, address.city, address.postalCode, address.country].map(normalize));
}

export function createIdentityConsistencyAgent(options: AgentOptions = {}) {
  return defineReviewer({
    id: 'identity',
    name: 'Identity Consistency Agent',
    goal: 'Determine whether declared identity values match synthetic document evidence.',
    responsibility: 'Compare names, date of birth, and residential address.',
  }, (onboardingCase) => {
    const { customer, identity, address, documents } = onboardingCase;
    const findings: AgentFinding[] = [];
    const matched: AgentFinding['evidence'] = [];

    function compare(field: string, expected: string, claims: { reference: string; value?: string }[]) {
      const provided = claims.filter(({ value }) => value !== undefined);
      if (provided.length === 0) {
        findings.push(finding('IDENTITY_EVIDENCE_MISSING', 'Supporting identity information is missing.', 'MEDIUM', {
          source: 'onboarding_case', reference: field, detail: 'No matching document field was supplied for comparison.',
        }));
      }
      for (const { value, reference } of provided) {
        if (value !== expected) {
          findings.push(finding('IDENTITY_MISMATCH', 'Identity information differs from supporting evidence.', 'MEDIUM', {
            source: 'document', reference, detail: `Document claim differs from the declared ${field}.`,
          }));
        } else {
          matched.push({ source: 'document', reference, detail: `The document supports the declared ${field}.` });
        }
      }
    }

    const identityDocuments = documents.filter(({ kind }) => kind === 'IDENTITY');
    compare('customer.fullName', normalize(customer.fullName), identityDocuments.map(({ reference, claims }) => ({
      reference, value: claims?.fullName && normalize(claims.fullName),
    })));
    compare('identity.dateOfBirth', identity.dateOfBirth, identityDocuments.map(({ reference, claims }) => ({
      reference, value: claims?.dateOfBirth,
    })));
    compare('address', normalizedAddress(address), documents.filter(({ kind }) => kind === 'PROOF_OF_ADDRESS')
      .map(({ reference, claims }) => ({
        reference, value: claims?.address && normalizedAddress(claims.address),
      })));

    if (normalize(customer.fullName) !== normalize(identity.fullName)) {
      findings.push(finding('DECLARED_NAME_MISMATCH', 'The declared customer and identity names differ.', 'MEDIUM', {
        source: 'onboarding_case', reference: 'customer.fullName / identity.fullName', detail: 'The normalized names differ.',
      }));
    }
    return findings.length > 0 ? findings : [
      finding('IDENTITY_CONSISTENT', 'Name, date of birth, and address match document evidence.', 'LOW', ...matched),
    ];
  }, options);
}
