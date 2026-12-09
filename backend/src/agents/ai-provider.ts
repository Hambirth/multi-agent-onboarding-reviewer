import type { z } from 'zod';
import type { Recommendation } from '@onboarding/shared';

import type { reasoningSchema } from '../policies/review-contracts.js';
export { reasoningSchema } from '../policies/review-contracts.js';

export interface AiProvider {
  summarize(input: {
    recommendation: Recommendation;
    findingCodes: readonly string[];
  }): Promise<z.infer<typeof reasoningSchema>>;
}

export const mockAiProvider: AiProvider = {
  async summarize({ recommendation, findingCodes }) {
    return {
      provider: 'mock',
      summary: `Deterministic recommendation: ${recommendation}. Evidence codes: ${findingCodes.join(', ')}.`,
    };
  },
};
