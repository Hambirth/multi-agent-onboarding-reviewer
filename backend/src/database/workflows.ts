import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { agentResultSchema, executionTraceSchema, workflowEventSchema, workflowSummarySchema } from '@onboarding/shared';
import type {
  AgentResult, AutonomyMode, ExecutionTrace, Recommendation, WorkflowEvent, WorkflowState, WorkflowSummary,
} from '@onboarding/shared';

const transitions: Record<WorkflowState, readonly WorkflowState[]> = {
  PENDING: ['RUNNING', 'FAILED'],
  RUNNING: ['ANALYSIS_COMPLETE', 'FAILED'],
  ANALYSIS_COMPLETE: ['AWAITING_HUMAN_REVIEW', 'FAILED'],
  AWAITING_HUMAN_REVIEW: ['COMPLETED'],
  COMPLETED: [],
  FAILED: [],
};

type EventDetails = Pick<WorkflowEvent, 'event' | 'status'> &
  Partial<Omit<WorkflowEvent, 'event' | 'status' | 'workflowRunId' | 'timestamp'>>;

function readJson(value: SQLOutputValue): unknown {
  if (typeof value !== 'string') throw new Error('Invalid stored workflow JSON.');
  return JSON.parse(value) as unknown;
}

export class WorkflowRepository {
  constructor(private readonly database: DatabaseSync) {}

  get(workflowRunId: string): WorkflowSummary | undefined {
    const row = this.database.prepare(`
      SELECT id AS workflowRunId, case_id AS caseId, state, autonomy_mode AS autonomyMode,
             recommendation, created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt
        FROM workflow_runs WHERE id = ?
    `).get(workflowRunId);
    return row && workflowSummarySchema.parse(row);
  }

  trace(workflowRunId: string): ExecutionTrace | undefined {
    const workflow = this.get(workflowRunId);
    if (!workflow) return undefined;

    const results = this.database.prepare(`
      SELECT id AS resultId, agent_name AS agentName, status, duration_ms AS durationMs, findings_json, evidence_json, error_json
        FROM agent_results WHERE workflow_run_id = ? ORDER BY rowid
    `).all(workflowRunId).map((row) => ({
      resultId: row.resultId, agentName: row.agentName, status: row.status, durationMs: row.durationMs,
      findings: readJson(row.findings_json), evidence: readJson(row.evidence_json),
      ...(row.error_json === null ? {} : { error: readJson(row.error_json) }),
    }));
    const events = this.database.prepare(`
      SELECT details_json FROM audit_logs WHERE workflow_run_id = ? AND event_type GLOB 'WORKFLOW_*' ORDER BY rowid
    `).all(workflowRunId).map((row) => readJson(row.details_json));

    return executionTraceSchema.parse({ ...workflow, results, events });
  }

  create(caseId: string, autonomyMode: AutonomyMode): WorkflowSummary {
    return this.transaction(() => {
      const created = workflowSummarySchema.parse({
        workflowRunId: randomUUID(), caseId, autonomyMode, state: 'PENDING',
        recommendation: null, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
      });
      this.database.prepare(`
        INSERT INTO workflow_runs (id, case_id, state, autonomy_mode, created_at) VALUES (?, ?, ?, ?, ?)
      `).run(created.workflowRunId, caseId, created.state, autonomyMode, created.createdAt);
      this.record(created, { event: 'STATE_CHANGED', status: 'PENDING' });
      return created;
    });
  }

  transition(
    workflow: WorkflowSummary,
    state: WorkflowState,
    options: { recommendation?: Recommendation; reason?: string } = {},
  ): WorkflowSummary {
    if (!transitions[workflow.state].includes(state)) {
      throw new Error(`Invalid workflow transition from ${workflow.state} to ${state}.`);
    }

    return this.transaction(() => {
      const timestamp = new Date().toISOString();
      const updated = workflowSummarySchema.parse({
        ...workflow, state,
        startedAt: state === 'RUNNING' ? timestamp : workflow.startedAt,
        finishedAt: state === 'AWAITING_HUMAN_REVIEW' || state === 'FAILED' ? timestamp : workflow.finishedAt,
        recommendation: options.recommendation ?? workflow.recommendation,
      });
      const update = this.database.prepare(`
        UPDATE workflow_runs SET state = ?, started_at = ?, finished_at = ?, recommendation = ?
          WHERE id = ? AND state = ?
      `).run(state, updated.startedAt, updated.finishedAt, updated.recommendation, workflow.workflowRunId, workflow.state);
      if (Number(update.changes) !== 1) throw new Error('Workflow state was already changed.');
      this.record(updated, { event: 'STATE_CHANGED', status: state, reason: options.reason });
      return updated;
    });
  }

  saveResult(workflow: WorkflowSummary, result: AgentResult, attempt: number): void {
    this.transaction(() => {
      const { agentName, status, findings, evidence, durationMs, error } = agentResultSchema.parse({
        agentName: result.agentName, status: result.status, findings: result.findings,
        evidence: result.evidence, durationMs: result.durationMs, error: result.error,
      });
      const resultId = randomUUID();
      this.database.prepare(`
        INSERT INTO agent_results
          (id, workflow_run_id, agent_name, status, findings_json, evidence_json, duration_ms, error_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(resultId, workflow.workflowRunId, agentName, status, JSON.stringify(findings), JSON.stringify(evidence),
        durationMs, error ? JSON.stringify(error) : null, new Date().toISOString());
      this.record(workflow, {
        event: 'RESULT_SAVED', status, agentName, attempt, durationMs, resultId,
        findingIndexes: findings.map((_, index) => index),
      });
    });
  }

  record(workflow: WorkflowSummary, details: EventDetails): void {
    const event = workflowEventSchema.parse({
      workflowRunId: workflow.workflowRunId, timestamp: new Date().toISOString(),
      ...details, agentName: details.agentName ?? null, attempt: details.attempt ?? null,
      durationMs: details.durationMs ?? null, resultId: details.resultId ?? null,
      findingIndexes: details.findingIndexes ?? [], reason: details.reason ?? null,
    });
    this.database.prepare(`
      INSERT INTO audit_logs (id, case_id, workflow_run_id, event_type, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), workflow.caseId, workflow.workflowRunId, `WORKFLOW_${event.event}`, JSON.stringify(event), event.timestamp);
  }

  private transaction<Result>(operation: () => Result): Result {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.database.exec('COMMIT');
      return result;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
}
