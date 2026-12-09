import { z } from 'zod';

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  SQLITE_PATH: z.string().trim().min(1).default('data/onboarding.sqlite'),
});

export const config = configSchema.parse(process.env);
