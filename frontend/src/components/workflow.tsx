import { useState } from 'react';
import type { FormEvent } from 'react';
import { humanReviewRequestSchema, reviewSimulationSchema } from '@onboarding/shared';
import type { AutonomyMode, HumanReviewRequest, PolicyDecision, ReviewSimulation, WorkflowSummary } from '@onboarding/shared';
import { Badge, Fields, formatDateTime, formatLabel, Glyph, Notice } from '../ui';

export const agentNames = {
  documents: 'Document Completeness Agent',
  identity: 'Identity Consistency Agent',
  risk: 'Risk Indicator Agent',
  recommendation: 'Recommendation Agent',
} as const;
export const defaultSimulation: ReviewSimulation = { agentId: 'risk', mode: 'TRANSIENT_FAILURE', attempts: 1 };

const policyReasons: Record<PolicyDecision['reasons'][number], string> = {
  HUMAN_APPROVAL_REQUIRED: 'This autonomy mode requires a human decision.',
  ALL_AUTOMATIC_CHECKS_PASSED: 'All required checks passed with low risk.',
  REQUIRED_REVIEW_UNAVAILABLE: 'At least one required agent result is unavailable.',
  DOCUMENT_CHECK_EXCEPTION: 'Supporting documents need attention.',
  IDENTITY_CHECK_EXCEPTION: 'Identity checks need attention.',
  RISK_CHECK_EXCEPTION: 'A synthetic risk or funding indicator needs attention.',
  RECOMMENDATION_UNAVAILABLE: 'A validated AI recommendation is unavailable.',
  RECOMMENDATION_NOT_APPROVE: 'The AI recommendation did not indicate approval.',
  RECOMMENDATION_INCONSISTENT: 'The recommendation and review evidence are inconsistent.',
};

interface SetupProps {
  mode: AutonomyMode;
  onMode: (mode: AutonomyMode) => void;
  simulation: ReviewSimulation | null;
  onSimulation: (simulation: ReviewSimulation | null) => void;
  running: boolean;
  disabled: boolean;
  onRun: () => void;
}

export function ReviewSetup({ mode, onMode, simulation, onSimulation, running, disabled, onRun }: SetupProps) {
  return (
    <section className="setup" aria-labelledby="review-setup-title">
      <div className="setup-heading"><span className="tile-icon green"><Glyph>▷</Glyph></span><div><h3 id="review-setup-title">Review setup</h3><p>Choose how the case is routed.</p></div></div>
      <fieldset className="mode-options" disabled={disabled}>
        <legend>Autonomy mode</legend>
        <label className={`mode-option ${mode === 'HUMAN_APPROVAL_REQUIRED' ? 'checked' : ''}`}>
          <input type="radio" name="autonomy" checked={mode === 'HUMAN_APPROVAL_REQUIRED'} onChange={() => onMode('HUMAN_APPROVAL_REQUIRED')} />
          <span><strong>Human approval required</strong><small>Every analyzed case goes to a reviewer.</small></span>
        </label>
        <label className={`mode-option ${mode === 'EXCEPTION_ONLY' ? 'checked' : ''}`}>
          <input type="radio" name="autonomy" checked={mode === 'EXCEPTION_ONLY'} onChange={() => onMode('EXCEPTION_ONLY')} />
          <span><strong>Exception only</strong><small>Complete eligible low-risk synthetic reviews automatically.</small></span>
        </label>
      </fieldset>
      <details className="simulation">
        <summary><Glyph>⚑</Glyph> Failure simulation</summary>
        <fieldset disabled={disabled}>
          <label className="checkbox-row"><input type="checkbox" checked={simulation !== null} onChange={(event) => onSimulation(event.target.checked ? defaultSimulation : null)} /> Enable simulation</label>
          {simulation && <>
            <label className="control">Agent
              <select aria-label="Simulation agent" value={simulation.agentId} onChange={(event) => {
                const agentId = reviewSimulationSchema.shape.agentId.parse(event.target.value);
                onSimulation({ ...simulation, agentId });
              }}>{reviewSimulationSchema.shape.agentId.options.map((agent) => <option key={agent} value={agent}>{agentNames[agent]}</option>)}</select>
            </label>
            <label className="control">Failure type
              <select aria-label="Failure type" value={simulation.mode} onChange={(event) => {
                const next = reviewSimulationSchema.shape.mode.parse(event.target.value);
                onSimulation({ ...simulation, mode: next });
              }}>{reviewSimulationSchema.shape.mode.options.map((value) => <option key={value} value={value}>{value === 'FAILURE' ? 'Terminal failure' : formatLabel(value)}</option>)}</select>
            </label>
            {simulation.mode !== 'FAILURE' && <label className="control">Attempts to affect
              <select value={simulation.attempts} onChange={(event) => onSimulation({ ...simulation, attempts: Number(event.target.value) })}>
                <option value={1}>1 attempt</option><option value={2}>2 attempts</option><option value={3}>3 attempts (exhaust retries)</option>
              </select>
            </label>}
            <p className="micro muted">Simulation affects this synthetic run only.</p>
          </>}
        </fieldset>
      </details>
      <button className="button primary wide" onClick={onRun} disabled={disabled}><Glyph>{running ? '◌' : '▷'}</Glyph>{running ? 'Running review…' : 'Run Review'}</button>
    </section>
  );
}

export function ReviewOutcome({ workflow }: { workflow: WorkflowSummary }) {
  const { policyDecision, humanReview } = workflow;
  return (
    <section className="aside-card" aria-labelledby="review-outcome-title">
      <h3 id="review-outcome-title">Review outcome</h3>
      <dl className="outcome-list">
        <div><dt>Workflow status</dt><dd><Badge value={workflow.state} /></dd></div>
        <div><dt>Consolidated recommendation</dt><dd>{workflow.recommendation ? <Badge value={workflow.recommendation} label={workflow.recommendation} /> : 'Pending'}</dd></div>
        <div><dt>Original AI recommendation</dt><dd>{workflow.aiRecommendation ? <Badge value={workflow.aiRecommendation} label={workflow.aiRecommendation} /> : 'Unavailable'}</dd></div>
        <div><dt>Human decision</dt><dd>{humanReview ? <Badge value={humanReview.decision} /> : 'None recorded'}</dd></div>
      </dl>
      {policyDecision && <div className="policy">
        <div className="section-heading"><h4>Autonomy policy</h4><Badge value={policyDecision.action} label={policyDecision.action === 'AUTO_COMPLETE' ? 'Auto-completed' : 'Human review'} /></div>
        <ul>{policyDecision.reasons.map((reason) => <li key={reason}>{policyReasons[reason]}</li>)}</ul>
        <p className="micro muted">{formatLabel(policyDecision.autonomyMode)} · {policyDecision.version}</p>
      </div>}
      {humanReview && <div className="policy human-record"><h4>Human review record</h4>
        <Fields values={[
          ['Reviewer', humanReview.reviewerId], ['Recorded', formatDateTime(humanReview.timestamp)], ['Reason', humanReview.reason],
        ]} />
      </div>}
    </section>
  );
}

export function HumanReviewForm({ workflow, disabled, submitting, onSubmit }: {
  workflow: WorkflowSummary; disabled: boolean; submitting: boolean; onSubmit: (input: HumanReviewRequest) => void;
}) {
  const [decision, setDecision] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const canApprove = workflow.policyDecision?.humanApprovalAllowed === true;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const parsed = humanReviewRequestSchema.safeParse({ decision, reason });
    if (!parsed.success) {
      setError(decision ? 'Enter a reason for this decision.' : 'Choose a decision and enter a reason.');
      return;
    }
    setError('');
    onSubmit(parsed.data);
  }

  return (
    <section className="aside-card" aria-labelledby="human-review-title">
      <h3 id="human-review-title">Human review</h3>
      <p className="micro muted">Synthetic assessment reviewer</p>
      {!canApprove && <p className="approval-note">Approval is blocked by the backend policy. You can reject or request more information.</p>}
      <form noValidate onSubmit={submit} className="human-form">
        <label className="control">Decision<select value={decision} disabled={disabled} onChange={(event) => setDecision(event.target.value)}>
          <option value="">Select a decision</option>
          <option value="APPROVE" disabled={!canApprove}>Approve</option>
          <option value="REJECT">Reject</option>
          <option value="REQUEST_ADDITIONAL_INFORMATION">Request additional information</option>
        </select></label>
        <label className="control">Review reason<textarea rows={3} required maxLength={1000} value={reason} disabled={disabled} onChange={(event) => setReason(event.target.value)} placeholder="Explain this synthetic decision…" /></label>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="button primary wide" disabled={disabled}>{submitting ? 'Submitting…' : 'Submit decision'}</button>
      </form>
    </section>
  );
}
