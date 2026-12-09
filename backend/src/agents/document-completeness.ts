import type { AgentOptions } from './agent.js';
import { defineReviewer } from './reviewer.js';
import { checkDocuments } from '../policies/mandatory-checks.js';

export function createDocumentCompletenessAgent(options: AgentOptions & { now?: () => Date } = {}) {
  return defineReviewer({
    id: 'documents',
    name: 'Document Completeness Agent',
    goal: 'Identify gaps in required synthetic document coverage.',
    responsibility: 'Check document categories and expiration dates.',
  }, (onboardingCase) => checkDocuments(onboardingCase, (options.now?.() ?? new Date()).toISOString().slice(0, 10)), options);
}
