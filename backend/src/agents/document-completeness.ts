import type { AgentFinding, OnboardingCase } from '@onboarding/shared';
import { finding } from './agent.js';
import type { AgentOptions } from './agent.js';
import { defineReviewer } from './reviewer.js';

export function createDocumentCompletenessAgent(options: AgentOptions & { now?: () => Date } = {}) {
  return defineReviewer({
    id: 'documents',
    name: 'Document Completeness Agent',
    goal: 'Identify gaps in required synthetic document coverage.',
    responsibility: 'Check document categories and expiration dates.',
  }, (onboardingCase) => {
    const today = (options.now?.() ?? new Date()).toISOString().slice(0, 10);
    const required: OnboardingCase['documents'][number]['kind'][] = ['IDENTITY', 'PROOF_OF_ADDRESS', 'SOURCE_OF_FUNDS'];
    if (onboardingCase.occupation.kind === 'COMPANY') required.push('COMPANY_REGISTRATION');

    const findings: AgentFinding[] = [];
    for (const kind of required) {
      if (!onboardingCase.documents.some((document) => document.kind === kind)) {
        findings.push(finding('DOCUMENT_MISSING', 'Required document is missing.', 'MEDIUM', {
          source: 'required_document', reference: kind, detail: 'No document of this category was supplied.',
        }));
      }
    }

    for (const document of onboardingCase.documents) {
      if (document.expiresOn && document.expiresOn < today) {
        findings.push(finding('DOCUMENT_EXPIRED', 'A supplied document has expired.', 'MEDIUM', {
          source: 'document', reference: document.reference, detail: `Expired on ${document.expiresOn}; checked on ${today}.`,
        }));
      }
    }

    if (findings.length === 0) {
      findings.push(finding('DOCUMENTS_COMPLETE', 'Required documents are present and no supplied documents have expired.', 'LOW',
        ...onboardingCase.documents.filter(({ kind }) => required.includes(kind)).map(({ kind, reference }) => ({
          source: 'document', reference, detail: `${kind} supplied.`,
        }))));
    }
    return findings;
  }, options);
}
