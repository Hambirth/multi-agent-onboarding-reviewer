import type { OnboardingCaseInput } from '@onboarding/shared';

function sampleCase(name: string, number: number): OnboardingCaseInput {
  const dateOfBirth = '1990-04-12';
  const address = {
    line1: `${number} Fictional Example Way`,
    city: 'Example City',
    postalCode: '00000',
    country: 'US',
  };
  const sourceOfFundsCategory = number === 4 ? 'BUSINESS_REVENUE' : 'SALARY';
  return {
    customer: { fullName: name, email: `case-${number}@example.test` },
    identity: {
      fullName: name,
      dateOfBirth,
      documentNumber: `SYNTH-ID-${number}`,
      issuingCountry: 'US',
    },
    address,
    occupation: { kind: 'EMPLOYMENT', employer: 'Fictional Example Works', jobTitle: 'Analyst' },
    documents: [
      { kind: 'IDENTITY', reference: `SYNTH-IDENTITY-${number}`, expiresOn: '2099-04-30',
        claims: { fullName: name, dateOfBirth } },
      { kind: 'PROOF_OF_ADDRESS', reference: `SYNTH-ADDRESS-${number}`, expiresOn: '2099-06-30',
        claims: { address } },
      { kind: 'SOURCE_OF_FUNDS', reference: `SYNTH-FUNDS-${number}`, expiresOn: null,
        claims: { sourceOfFundsCategory } },
    ],
    sourceOfFunds: { category: 'SALARY', description: 'Synthetic payroll records.' },
    syntheticScreening: { pep: 'NO_INDICATOR', sanctions: 'NO_MATCH' },
  };
}

const complete = sampleCase('Avery Example', 1);
const missingDocuments = sampleCase('Blair Example', 2);
const identityMismatch = sampleCase('Casey Example', 3);
const pep = sampleCase('Devon Example', 4);
const sanctionsMatch = sampleCase('Ellis Example', 5);

export const sampleCases: readonly OnboardingCaseInput[] = [
  complete,
  { ...missingDocuments, documents: missingDocuments.documents.filter(({ kind }) => kind === 'IDENTITY') },
  { ...identityMismatch, identity: { ...identityMismatch.identity, fullName: 'Cameron Example' } },
  {
    ...pep,
    occupation: {
      kind: 'COMPANY',
      companyName: 'Fictional Example Trading',
      registrationNumber: 'SYNTH-CO-4',
    },
    sourceOfFunds: { category: 'BUSINESS_REVENUE', description: 'Synthetic company revenue records.' },
    documents: [...pep.documents, {
      kind: 'COMPANY_REGISTRATION', reference: 'SYNTH-REGISTRATION-4', expiresOn: null,
    }],
    syntheticScreening: { pep: 'INDICATOR', sanctions: 'NO_MATCH' },
  },
  { ...sanctionsMatch, syntheticScreening: { pep: 'NO_INDICATOR', sanctions: 'POTENTIAL_MATCH' } },
];
