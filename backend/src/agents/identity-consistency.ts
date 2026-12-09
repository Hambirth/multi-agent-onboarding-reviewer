import type { AgentOptions } from './agent.js';
import { defineReviewer } from './reviewer.js';
import { checkIdentity } from '../policies/mandatory-checks.js';

export function createIdentityConsistencyAgent(options: AgentOptions = {}) {
  return defineReviewer({
    id: 'identity',
    name: 'Identity Consistency Agent',
    goal: 'Determine whether declared identity values match synthetic document evidence.',
    responsibility: 'Compare names, date of birth, and residential address.',
  }, checkIdentity, options);
}
