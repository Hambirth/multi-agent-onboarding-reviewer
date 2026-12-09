import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  agentResultSchema, executionTraceSchema, humanReviewRequestSchema, humanReviewSchema,
  policyDecisionSchema, workflowEventSchema, workflowSummarySchema,
} from '@onboarding/shared';
import { mandatoryCheckExceptions, policyVersion } from '../policies/autonomy.js';
import { findCase } from './cases.js';
import type {
  AgentResult, AutonomyMode, ExecutionTrace, HumanReviewRequest, PolicyDecision, Recommendation,
  WorkflowEvent, WorkflowState, WorkflowSummary,
} from '@onboarding/shared';

const transitions: Record<WorkflowState, readonly WorkflowState[]> = {
  PENDING: ['RUNNING', 'FAILED'],
  RUNNING: ['ANALYSIS_COMPLETE', 'FAILED'],
  ANALYSIS_COMPLETE: ['AWAITING_HUMAN_REVIEW', 'COMPLETED', 'FAILED'],
  AWAITING_HUMAN_REVIEW: ['COMPLETED', 'ADDITIONAL_INFORMATION_REQUIRED'],
  ADDITIONAL_INFORMATION_REQUIRED: [],
  COMPLETED: [],
  FAILED: ['AWAITING_HUMAN_REVIEW'],
};

export const syntheticReviewerId = 'synthetic-assessment-reviewer';
export class WorkflowNotFoundError extends Error {}
export class HumanReviewConflictError extends Error {}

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
             recommendation, ai_recommendation AS aiRecommendation, policy_decision_json AS policy,
             created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt
        FROM workflow_runs WHERE id = ?
    `).get(workflowRunId);
    if (!row) return undefined;
    const { policy, ...summary } = row;
    const humanReview = this.database.prepare(`
      SELECT id AS reviewId, reviewer_reference AS reviewerId, created_at AS timestamp,
             COALESCE(decision, CASE WHEN recommendation = 'MANUAL_REVIEW'
               THEN 'REQUEST_ADDITIONAL_INFORMATION' ELSE recommendation END) AS decision,
             COALESCE(NULLIF(TRIM(notes), ''), 'Legacy review reason unavailable.') AS reason
        FROM human_reviews WHERE workflow_run_id = ? ORDER BY rowid LIMIT 1
    `).get(workflowRunId);
    return workflowSummarySchema.parse({
      ...summary, policyDecision: policy === null ? null : readJson(policy), humanReview: humanReview ?? null,
    });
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
        recommendation: null, aiRecommendation: null, policyDecision: null, humanReview: null,
        createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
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
    state: 'RUNNING' | 'ANALYSIS_COMPLETE' | 'FAILED',
    options: { recommendation?: Recommendation; reason?: string } = {},
  ): WorkflowSummary {
    const fields = options.recommendation ? { recommendation: options.recommendation } : {};
    return this.transaction(() => this.move(workflow, state, fields, options.reason));
  }

  applyPolicy(workflow: WorkflowSummary, decision: PolicyDecision, aiRecommendation: Recommendation | null): WorkflowSummary {
    const policyDecision = policyDecisionSchema.parse(decision);
    const auto = policyDecision.action === 'AUTO_COMPLETE';
    if (policyDecision.autonomyMode !== workflow.autonomyMode || workflow.policyDecision ||
      (workflow.state !== 'ANALYSIS_COMPLETE' && workflow.state !== 'FAILED') ||
      (auto && (workflow.state !== 'ANALYSIS_COMPLETE' || workflow.autonomyMode !== 'EXCEPTION_ONLY' ||
        !policyDecision.humanApprovalAllowed || aiRecommendation !== 'APPROVE'))) {
      throw new Error('Policy decision cannot be applied to this workflow.');
    }

    return this.transaction(() => {
      this.record(workflow, { event: 'POLICY_EVALUATED', status: workflow.state, policyDecision });
      return this.move(workflow, auto ? 'COMPLETED' : 'AWAITING_HUMAN_REVIEW', {
        aiRecommendation, policyDecision,
        recommendation: policyDecision.humanApprovalAllowed ? aiRecommendation ?? 'MANUAL_REVIEW' : 'MANUAL_REVIEW',
      });
    });
  }

  submitHumanReview(workflowRunId: string, input: HumanReviewRequest): WorkflowSummary {
    const decision = humanReviewRequestSchema.parse(input);
    return this.transaction(() => {
      const workflow = this.get(workflowRunId);
      if (!workflow) throw new WorkflowNotFoundError('Workflow not found.');
      if (workflow.humanReview) throw new HumanReviewConflictError('A human review already exists for this workflow.');
      if (workflow.state !== 'AWAITING_HUMAN_REVIEW') {
        throw new HumanReviewConflictError('Workflow is not awaiting human review.');
      }
      if (decision.decision === 'APPROVE') {
        if (workflow.policyDecision?.version !== policyVersion) {
          throw new HumanReviewConflictError('Rerun the review under the current policy before approving.');
        }
        const onboardingCase = findCase(this.database, workflow.caseId);
        if (workflow.policyDecision?.humanApprovalAllowed !== true || !onboardingCase ||
          mandatoryCheckExceptions(onboardingCase, new Date().toISOString().slice(0, 10)).length > 0) {
          throw new HumanReviewConflictError('Unresolved mandatory checks prevent approval.');
        }
      }

      const humanReview = humanReviewSchema.parse({
        ...decision, reviewId: randomUUID(), reviewerId: syntheticReviewerId, timestamp: new Date().toISOString(),
      });
      this.database.prepare(`
        INSERT INTO human_reviews (id, workflow_run_id, reviewer_reference, recommendation, decision, notes, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(humanReview.reviewId, workflowRunId, humanReview.reviewerId,
        humanReview.decision === 'REQUEST_ADDITIONAL_INFORMATION' ? 'MANUAL_REVIEW' : humanReview.decision,
        humanReview.decision, humanReview.reason, humanReview.timestamp);
      const { reviewId, reviewerId } = humanReview;
      this.record(workflow, {
        event: 'HUMAN_REVIEW_RECORDED', status: workflow.state, humanReview: { reviewId, reviewerId, decision: decision.decision },
      });
      return this.move(workflow, decision.decision === 'REQUEST_ADDITIONAL_INFORMATION'
        ? 'ADDITIONAL_INFORMATION_REQUIRED' : 'COMPLETED', { humanReview });
    });
  }

  private move(
    workflow: WorkflowSummary,
    state: WorkflowState,
    fields: Partial<Pick<WorkflowSummary, 'aiRecommendation' | 'recommendation' | 'policyDecision' | 'humanReview'>>,
    reason?: string,
  ): WorkflowSummary {
    if (!transitions[workflow.state].includes(state)) {
      throw new Error(`Invalid workflow transition from ${workflow.state} to ${state}.`);
    }

    const timestamp = new Date().toISOString();
    const updated = workflowSummarySchema.parse({
      ...workflow, ...fields, state,
      startedAt: state === 'RUNNING' ? timestamp : workflow.startedAt,
      finishedAt: state === 'RUNNING' || state === 'ANALYSIS_COMPLETE' ? null : timestamp,
    });
    const update = this.database.prepare(`
      UPDATE workflow_runs SET state = ?, started_at = ?, finished_at = ?, recommendation = ?,
        ai_recommendation = ?, policy_decision_json = ?
        WHERE id = ? AND state = ?
    `).run(state, updated.startedAt, updated.finishedAt, updated.recommendation, updated.aiRecommendation,
      updated.policyDecision ? JSON.stringify(updated.policyDecision) : null, workflow.workflowRunId, workflow.state);
    if (Number(update.changes) !== 1) throw new Error('Workflow state was already changed.');
    this.record(updated, { event: 'STATE_CHANGED', status: state, reason });
    return updated;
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
      workflowRunId: workflow.workflowRunId, timestamp: new Date().toISOString(), autonomyMode: workflow.autonomyMode,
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
