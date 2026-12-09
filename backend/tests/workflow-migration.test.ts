import { expect, it } from 'vitest';
import { initializeDatabase } from '../src/database/schema.js';
import { seedDatabase } from '../src/database/seed.js';
import { openDatabase } from '../src/database/sqlite.js';
import { WorkflowRepository } from '../src/database/workflows.js';

it('migrates the old workflow state constraint while preserving linked records', () => {
  const database = openDatabase(':memory:');
  try {
    seedDatabase(database);
    const repository = new WorkflowRepository(database);
    const pending = repository.create('00000000-0000-4000-8000-000000000001', 'EXCEPTION_ONLY');
    const workflow = repository.transition(pending, 'RUNNING');
    repository.saveResult(workflow, {
      agentName: 'Synthetic test agent', durationMs: 2, status: 'SUCCEEDED', findings: [], evidence: [],
    }, 1);
    database.prepare(`
      INSERT INTO human_reviews (id, workflow_run_id, reviewer_reference, recommendation, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('review-1', workflow.workflowRunId, 'synthetic-reviewer', 'MANUAL_REVIEW', workflow.createdAt);

    const table = database.prepare("SELECT sql FROM sqlite_schema WHERE name = 'workflow_runs'").get();
    if (typeof table?.sql !== 'string') throw new Error('Workflow table is missing.');
    const legacyTable = table.sql.replace('CREATE TABLE workflow_runs', 'CREATE TABLE legacy_runs')
      .replace(", 'ANALYSIS_COMPLETE'", '');
    database.exec(`
      PRAGMA foreign_keys = OFF;
      ${legacyTable};
      INSERT INTO legacy_runs SELECT * FROM workflow_runs;
      DROP TABLE workflow_runs;
      ALTER TABLE legacy_runs RENAME TO workflow_runs;
      CREATE UNIQUE INDEX workflow_runs_id_case_id_idx ON workflow_runs(id, case_id);
      PRAGMA foreign_keys = ON;
    `);

    initializeDatabase(database);
    expect(database.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
    expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const trace = repository.trace(workflow.workflowRunId);
    expect(trace?.state).toBe('RUNNING');
    expect(trace?.events).toHaveLength(3);
    expect(trace?.results).toHaveLength(1);
    expect(database.prepare('SELECT workflow_run_id FROM human_reviews').get()?.workflow_run_id).toBe(workflow.workflowRunId);
    expect(repository.transition(workflow, 'ANALYSIS_COMPLETE').state).toBe('ANALYSIS_COMPLETE');
  } finally {
    database.close();
  }
});
