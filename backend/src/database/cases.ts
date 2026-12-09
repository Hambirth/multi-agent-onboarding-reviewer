import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { onboardingCaseInputSchema, onboardingCaseSchema } from '@onboarding/shared';
import type { OnboardingCase, OnboardingCaseInput } from '@onboarding/shared';

function fromRow(row: Record<string, SQLOutputValue>): OnboardingCase {
  if (typeof row.details_json !== 'string') throw new Error('Invalid stored onboarding case payload');
  return onboardingCaseSchema.parse({
    ...JSON.parse(row.details_json),
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export function listCases(database: DatabaseSync): OnboardingCase[] {
  return database.prepare(`
    SELECT id, details_json, created_at, updated_at
    FROM onboarding_cases ORDER BY created_at, id
  `).all().map(fromRow);
}

export function findCase(database: DatabaseSync, id: string): OnboardingCase | undefined {
  const row = database.prepare(`
    SELECT id, details_json, created_at, updated_at FROM onboarding_cases WHERE id = ?
  `).get(id);
  return row && fromRow(row);
}

export function createCase(database: DatabaseSync, input: OnboardingCaseInput): OnboardingCase {
  const details = onboardingCaseInputSchema.parse(input);
  const id = randomUUID();
  const now = new Date().toISOString();
  database.prepare(`
    INSERT INTO onboarding_cases (id, details_json, created_at, updated_at) VALUES (?, ?, ?, ?)
  `).run(id, JSON.stringify(details), now, now);

  return { ...details, id, createdAt: now, updatedAt: now };
}
