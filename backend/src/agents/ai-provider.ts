import { z } from 'zod';
import type { Recommendation } from '@onboarding/shared';

export const reasoningSchema = z.strictObject({
  provider: z.string().min(1),
  summary: z.string().min(1),
});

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
