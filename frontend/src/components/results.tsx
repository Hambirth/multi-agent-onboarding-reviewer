import type { ExecutionTrace, WorkflowEvent } from '@onboarding/shared';
import { Badge, formatDateTime, formatLabel, Glyph, Notice } from '../ui';
import { agentNames } from './workflow';

type Result = ExecutionTrace['results'][number];

function AgentCard({ name, result, hasTrace }: { name: string; result?: Result; hasTrace: boolean }) {
  return (
    <article className="agent-card">
      <header><span className="tile-icon blue"><Glyph>▤</Glyph></span><div><h3>{name}</h3>
        <p>{result ? `${result.durationMs} ms execution` : hasTrace ? 'No persisted result' : 'No review recorded'}</p></div>
        {result && <Badge value={result.status} />}
      </header>
      {result?.error && <Notice kind="error">{formatLabel(result.error.code)} · {result.error.message}</Notice>}
      {result && result.findings.length === 0 && <p className="muted">No findings recorded.</p>}
      {result?.findings.map((finding, index) => (
        <section className="finding" key={`${finding.code}-${index}`}>
          <div className="section-heading"><strong>{formatLabel(finding.code)}</strong><Badge value={finding.riskLevel} label={`${formatLabel(finding.riskLevel)} risk`} /></div>
          <p>{finding.summary}</p>
          {finding.evidence.length > 0 && <details className="evidence"><summary>Supporting evidence ({finding.evidence.length})</summary>
            <ul>{finding.evidence.map((item, evidenceIndex) => <li key={evidenceIndex}><strong>{item.reference}</strong> <small>· {formatLabel(item.source)}</small><p>{item.detail}</p></li>)}</ul>
          </details>}
        </section>
      ))}
      {result?.findings.length === 0 && result.evidence.length > 0 && <ul className="evidence-list">{result.evidence.map((item, index) => <li key={index}>{item.reference} · {item.detail}</li>)}</ul>}
    </article>
  );
}

export function AgentFindings({ trace }: { trace?: ExecutionTrace }) {
  const expected = Object.values(agentNames);
  const resultNames = Array.from(new Set([...expected, ...(trace?.results.map((result) => result.agentName) ?? [])]));
  return (
    <section className="findings-area" aria-label="Agent findings">
      <div className="results-heading"><h3>Agent findings</h3><p>Structured findings and evidence saved by the review workflow.</p></div>
      {resultNames.map((name) => <AgentCard key={name} name={name} hasTrace={!!trace} result={trace?.results.find((result) => result.agentName === name)} />)}
    </section>
  );
}

export function WorkflowTrace({ trace }: { trace?: ExecutionTrace }) {
  const events = trace?.events ?? [];
  if (!events.length) {
    return <section className="empty"><span className="tile-icon blue"><Glyph>≡</Glyph></span><h3>No trace events yet</h3><p>Run a review to record agent attempts and workflow events.</p></section>;
  }
  const retries = events.filter(({ event }) => event === 'RETRY_SCHEDULED').length;
  const failures = events.filter(({ event, status }) => event === 'ATTEMPT_FINISHED' && status === 'FAILED').length;

  function eventDetail(row: WorkflowEvent): string {
    if (row.reason) return formatLabel(row.reason);
    if (row.humanReview) return formatLabel(row.humanReview.decision);
    if (row.policyDecision) return formatLabel(row.policyDecision.action);
    return row.durationMs === null ? '—' : `${row.durationMs} ms`;
  }

  return (
    <section className="trace-area">
      <div className="results-heading"><h3>Execution trace</h3><p>{events.length} events · {retries} retries · {failures} failed attempts</p></div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable execution trace">
        <table className="trace-table">
          <thead><tr><th scope="col">Timestamp</th><th scope="col">Agent</th><th scope="col">Event</th><th scope="col">Attempt</th><th scope="col">Status</th><th scope="col">Reason / detail</th></tr></thead>
          <tbody>{events.map((row, index) => <tr key={`${row.timestamp}-${index}`}>
            <td><time dateTime={row.timestamp}>{formatDateTime(row.timestamp)}</time></td>
            <td>{row.agentName ?? 'Workflow'}</td><td>{formatLabel(row.event)}</td><td>{row.attempt ?? '—'}</td>
            <td><Badge value={row.status} /></td><td>{eventDetail(row)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}
