import type { DatabaseSync } from 'node:sqlite';

const workflowColumns = `
  id TEXT PRIMARY KEY NOT NULL,
  case_id TEXT NOT NULL REFERENCES onboarding_cases(id),
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'RUNNING', 'ANALYSIS_COMPLETE', 'AWAITING_HUMAN_REVIEW', 'ADDITIONAL_INFORMATION_REQUIRED', 'COMPLETED', 'FAILED')),
  autonomy_mode TEXT NOT NULL CHECK (autonomy_mode IN ('HUMAN_APPROVAL_REQUIRED', 'EXCEPTION_ONLY')),
  recommendation TEXT CHECK (recommendation IN ('APPROVE', 'REJECT', 'MANUAL_REVIEW')),
  ai_recommendation TEXT CHECK (ai_recommendation IN ('APPROVE', 'REJECT', 'MANUAL_REVIEW')),
  policy_decision_json TEXT CHECK (json_valid(policy_decision_json)),
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
`;

export function initializeDatabase(database: DatabaseSync): void {
  // Rebuilding the workflow table must preserve the existing child tables.
  database.exec('PRAGMA foreign_keys = OFF');
  try {
    database.exec('BEGIN IMMEDIATE');
    try {
      initializeTables(database);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  } finally {
    database.exec('PRAGMA foreign_keys = ON');
  }
}

function initializeTables(database: DatabaseSync): void {
  const existing = database.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'workflow_runs'").get();
  const needsMigration = typeof existing?.sql === 'string' && !existing.sql.includes("'ADDITIONAL_INFORMATION_REQUIRED'");
  if (needsMigration) {
    database.exec(`
      CREATE TABLE workflow_runs_migration (${workflowColumns}) STRICT;
      INSERT INTO workflow_runs_migration (id, case_id, state, autonomy_mode, recommendation, created_at, started_at, finished_at)
        SELECT id, case_id, state, autonomy_mode, recommendation, created_at, started_at, finished_at FROM workflow_runs;
      DROP TABLE workflow_runs;
      ALTER TABLE workflow_runs_migration RENAME TO workflow_runs;
    `);
  }

  database.exec(`
      CREATE TABLE IF NOT EXISTS onboarding_cases (
        id TEXT PRIMARY KEY NOT NULL,
        details_json TEXT NOT NULL CHECK (json_valid(details_json)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS workflow_runs (${workflowColumns}) STRICT;

      CREATE TABLE IF NOT EXISTS agent_results (
        id TEXT PRIMARY KEY NOT NULL,
        workflow_run_id TEXT NOT NULL REFERENCES workflow_runs(id),
        agent_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED', 'SKIPPED')),
        findings_json TEXT NOT NULL CHECK (json_valid(findings_json)),
        evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
        duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
        error_json TEXT CHECK (json_valid(error_json)),
        created_at TEXT NOT NULL,
        CHECK ((status = 'FAILED') = (error_json IS NOT NULL))
      ) STRICT;

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY NOT NULL,
        case_id TEXT NOT NULL REFERENCES onboarding_cases(id),
        workflow_run_id TEXT,
        event_type TEXT NOT NULL,
        details_json TEXT NOT NULL CHECK (json_valid(details_json)),
        created_at TEXT NOT NULL,
        FOREIGN KEY (workflow_run_id, case_id) REFERENCES workflow_runs(id, case_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS human_reviews (
        id TEXT PRIMARY KEY NOT NULL,
        workflow_run_id TEXT NOT NULL REFERENCES workflow_runs(id),
        reviewer_reference TEXT NOT NULL,
        recommendation TEXT NOT NULL CHECK (recommendation IN ('APPROVE', 'REJECT', 'MANUAL_REVIEW')),
        decision TEXT CHECK (decision IN ('APPROVE', 'REJECT', 'REQUEST_ADDITIONAL_INFORMATION')),
        notes TEXT,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_id_case_id_idx ON workflow_runs(id, case_id);
      CREATE INDEX IF NOT EXISTS workflow_runs_case_id_idx ON workflow_runs(case_id);
      CREATE INDEX IF NOT EXISTS agent_results_workflow_run_id_idx ON agent_results(workflow_run_id);
      CREATE INDEX IF NOT EXISTS audit_logs_case_id_idx ON audit_logs(case_id);
      CREATE INDEX IF NOT EXISTS audit_logs_run_case_idx ON audit_logs(workflow_run_id, case_id);
      CREATE INDEX IF NOT EXISTS human_reviews_workflow_run_id_idx ON human_reviews(workflow_run_id);
  `);
  const reviewColumns = database.prepare('PRAGMA table_info(human_reviews)').all();
  if (!reviewColumns.some(({ name }) => name === 'decision')) {
    database.exec(`ALTER TABLE human_reviews ADD COLUMN decision TEXT
      CHECK (decision IN ('APPROVE', 'REJECT', 'REQUEST_ADDITIONAL_INFORMATION'))`);
  }
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS one_submitted_human_review_per_run
    ON human_reviews(workflow_run_id) WHERE decision IS NOT NULL`);
  if (needsMigration && database.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Workflow migration failed the foreign key check.');
  }
}
