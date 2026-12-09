import { expect, it } from 'vitest';
import { agentResultSchema } from '@onboarding/shared';
import { createCase, listCases } from '../src/database/cases.js';
import { sampleCases } from '../src/database/sample-cases.js';
import { initializeDatabase } from '../src/database/schema.js';
import { seedDatabase } from '../src/database/seed.js';
import { openDatabase } from '../src/database/sqlite.js';

it('creates all five tables and enforces foreign keys', () => {
  const database = openDatabase(':memory:');
  try {
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
    expect(tables.map(({ name }) => name)).toEqual([
      'agent_results', 'audit_logs', 'human_reviews', 'onboarding_cases', 'workflow_runs',
    ]);
    expect(database.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);

    const insert = database.prepare(`
      INSERT INTO workflow_runs (id, case_id, state, autonomy_mode, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const now = new Date().toISOString();
    expect(() => insert.run('run-1', 'missing', 'PENDING', 'EXCEPTION_ONLY', now))
      .toThrow(/FOREIGN KEY constraint failed/);

    const first = createCase(database, sampleCases[0]);
    const second = createCase(database, sampleCases[1]);
    insert.run('run-1', first.id, 'PENDING', 'EXCEPTION_ONLY', now);
    const audit = database.prepare(`
      INSERT INTO audit_logs (id, case_id, workflow_run_id, event_type, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    expect(() => audit.run('audit-1', second.id, 'run-1', 'TEST', '{}', now))
      .toThrow(/FOREIGN KEY constraint failed/);
    expect(() => audit.run('audit-1', first.id, 'run-1', 'TEST', '{}', now)).not.toThrow();
  } finally {
    database.close();
  }
});

it('reinitializes and reseeds without changing existing rows', () => {
  const database = openDatabase(':memory:');
  try {
    expect(seedDatabase(database)).toBe(5);
    createCase(database, sampleCases[0]);
    const before = listCases(database);
    initializeDatabase(database);
    expect(seedDatabase(database)).toBe(0);
    expect(listCases(database)).toEqual(before);
    expect(before).toHaveLength(6);
  } finally {
    database.close();
  }
});

it('validates agent result status, timing, evidence, and failure details', () => {
  const result = {
    agentName: 'Synthetic test agent',
    status: 'SUCCEEDED',
    findings: [{ code: 'TEST', summary: 'Test finding', riskLevel: 'LOW', evidence: [] }],
    evidence: [{ source: 'test', reference: 'fixture', detail: 'Synthetic evidence.' }],
    durationMs: 12,
  };
  const error = { code: 'TEST_ERROR', message: 'Synthetic failure.' };

  expect(agentResultSchema.safeParse(result).success).toBe(true);
  expect(agentResultSchema.safeParse({ ...result, status: 'FAILED', error }).success).toBe(true);
  expect(agentResultSchema.safeParse({ ...result, status: 'FAILED' }).success).toBe(false);
  expect(agentResultSchema.safeParse({ ...result, error }).success).toBe(false);
  expect(agentResultSchema.safeParse({ ...result, evidence: [{}] }).success).toBe(false);
  expect(agentResultSchema.safeParse({ ...result, durationMs: -1 }).success).toBe(false);
});
