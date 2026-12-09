import type { AgentFinding, OnboardingCase } from '@onboarding/shared';
import { finding } from './review-contracts.js';

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}

function normalizedAddress(address: OnboardingCase['address']): string {
  return JSON.stringify([address.line1, address.city, address.postalCode, address.country].map(normalize));
}

export function checkDocuments(onboardingCase: OnboardingCase, today: string): AgentFinding[] {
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
}

export function checkIdentity(onboardingCase: OnboardingCase): AgentFinding[] {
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
}

export function checkRisk({ syntheticScreening, sourceOfFunds, documents }: OnboardingCase): AgentFinding[] {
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
}
