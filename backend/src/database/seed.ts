import type { DatabaseSync } from 'node:sqlite';
import { onboardingCaseInputSchema } from '@onboarding/shared';
import { sampleCases } from './sample-cases.js';

export function seedDatabase(database: DatabaseSync): number {
  const cases = onboardingCaseInputSchema.array().parse(sampleCases);
  const insert = database.prepare(`
    INSERT INTO onboarding_cases (id, details_json, created_at, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
  `);
  const timestamp = new Date().toISOString();
  let inserted = 0;

  database.exec('BEGIN IMMEDIATE');
  try {
    for (const [index, details] of cases.entries()) {
      const id = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
      inserted += Number(insert.run(id, JSON.stringify(details), timestamp, timestamp).changes);
    }
    database.exec('COMMIT');
    return inserted;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
