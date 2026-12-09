import type { AgentOptions } from './agent.js';
import { defineReviewer } from './reviewer.js';
import { checkRisk } from '../policies/mandatory-checks.js';

export function createRiskIndicatorAgent(options: AgentOptions = {}) {
  return defineReviewer({
    id: 'risk',
    name: 'Risk Indicator Agent',
    goal: 'Surface synthetic screening and funding indicators for review.',
    responsibility: 'Assess synthetic PEP and sanctions flags and compare declared funding to document evidence.',
  }, checkRisk, options);
}
