import { useEffect, useRef, useState } from 'react';
import { startReviewRequestSchema } from '@onboarding/shared';
import type {
  AutonomyMode, ExecutionTrace, HealthResponse, HumanReviewRequest, OnboardingCase, ReviewSimulation, WorkflowSummary,
} from '@onboarding/shared';
import { api, messageFor } from './api';
import { CaseDetails, CaseQueue, hasScreeningFlag } from './components/cases';
import { CreateCaseDialog } from './components/create-case';
import { AgentFindings, WorkflowTrace } from './components/results';
import { HumanReviewForm, ReviewOutcome, ReviewSetup } from './components/workflow';
import { Badge, Glyph, initials, Notice } from './ui';

const views = [
  { id: 'case', label: 'Case details', navigation: 'Case dashboard', icon: '⊞' },
  { id: 'agents', label: 'Agent findings', navigation: 'Agent findings', icon: '▤' },
  { id: 'trace', label: 'Execution trace', navigation: 'Execution trace', icon: '≡' },
] as const;

type View = (typeof views)[number]['id'];
type RunRecord = { workflow: WorkflowSummary; trace?: ExecutionTrace; traceError?: string };
type Activity = 'review' | 'human' | null;

function savedRun(caseId: string, workflowId?: string): string | null {
  try {
    const key = `casedesk.workflow.${caseId}`;
    if (workflowId) sessionStorage.setItem(key, workflowId);
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function Metric({ label, count, detail, icon, tone }: { label: string; count: number; detail: string; icon: string; tone: string }) {
  return <div className="metric panel"><span className={`tile-icon ${tone}`}><Glyph>{icon}</Glyph></span>
    <div><span className="metric-label">{label}</span><strong>{count}</strong><p>{detail}</p></div>
  </div>;
}

export function App() {
  const [cases, setCases] = useState<OnboardingCase[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [casesLoading, setCasesLoading] = useState(true);
  const [casesError, setCasesError] = useState('');
  const [reload, setReload] = useState(0);
  const [health, setHealth] = useState<HealthResponse['status'] | 'checking'>('checking');
  const [records, setRecords] = useState<Record<string, RunRecord>>({});
  const [restoreError, setRestoreError] = useState('');
  const [restoreRetry, setRestoreRetry] = useState(0);
  const [view, setView] = useState<View>('case');
  const [mode, setMode] = useState<AutonomyMode>('HUMAN_APPROVAL_REQUIRED');
  const [simulation, setSimulation] = useState<ReviewSimulation | null>(null);
  const [activity, setActivity] = useState<Activity>(null);
  const [notification, setNotification] = useState<{ kind: 'success' | 'error'; text: string }>();
  const [showCreate, setShowCreate] = useState(false);
  const actionLock = useRef(false);
  const workspace = useRef<HTMLElement>(null);
  const entry = cases.find((candidate) => candidate.id === selectedId);
  const record = entry ? records[entry.id] : undefined;
  const workflow = record?.workflow;
  const waitingForTrace = !!workflow && !record?.trace && !record?.traceError;
  const busy = activity !== null;

  useEffect(() => {
    const controller = new AbortController();
    void api.health(controller.signal).then((result) => {
      if (!controller.signal.aborted) setHealth(result.status);
    }).catch(() => { if (!controller.signal.aborted) setHealth('unavailable'); });
    void api.listCases(controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      setCases(list);
      setSelectedId((current) => list.some((item) => item.id === current) ? current : list[0]?.id);
      setCasesError('');
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setCasesError(messageFor(error));
    }).finally(() => { if (!controller.signal.aborted) setCasesLoading(false); });
    return () => controller.abort();
  }, [reload]);

  async function loadTrace(caseId: string, workflowId: string, signal?: AbortSignal) {
    setRecords((current) => {
      const stored = current[caseId];
      return stored?.workflow.workflowRunId === workflowId
        ? { ...current, [caseId]: { ...stored, traceError: undefined } } : current;
    });
    try {
      const trace = await api.trace(workflowId, signal);
      if (signal?.aborted) return;
      setRecords((current) => {
        const stored = current[caseId];
        if (stored?.workflow.workflowRunId !== workflowId || (stored.workflow.humanReview && !trace.humanReview)) return current;
        return { ...current, [caseId]: { workflow: trace, trace } };
      });
    } catch (error) {
      if (signal?.aborted) return;
      setRecords((current) => current[caseId]?.workflow.workflowRunId === workflowId
        ? { ...current, [caseId]: { ...current[caseId], traceError: messageFor(error) } } : current);
    }
  }

  const selectedIsLoaded = !!record;
  useEffect(() => {
    if (!selectedId || selectedIsLoaded) return;
    const controller = new AbortController();
    const id = savedRun(selectedId);
    if (!id) return;
    void api.workflow(id, controller.signal).then((summary) => {
      if (!controller.signal.aborted && summary.caseId === selectedId) {
        setRecords((current) => current[selectedId] ? current : { ...current, [selectedId]: { workflow: summary } });
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setRestoreError(messageFor(error));
    });
    return () => controller.abort();
  }, [selectedId, selectedIsLoaded, restoreRetry]);

  const workflowId = workflow?.workflowRunId;
  const [traceReload, setTraceReload] = useState(0);
  useEffect(() => {
    if (!selectedId || !workflowId) return;
    const controller = new AbortController();
    void loadTrace(selectedId, workflowId, controller.signal);
    return () => controller.abort();
  }, [selectedId, workflowId, traceReload]);

  function changeCase(id: string) {
    setSelectedId(id);
    setView('case');
    setMode(records[id]?.workflow.autonomyMode ?? 'HUMAN_APPROVAL_REQUIRED');
    setSimulation(null);
    setNotification(undefined);
    setRestoreError('');
  }

  async function perform(kind: Exclude<Activity, null>, operation: () => Promise<WorkflowSummary>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setActivity(kind);
    setNotification(undefined);
    setRestoreError('');
    try {
      const summary = await operation();
      savedRun(summary.caseId, summary.workflowRunId);
      setRecords((current) => ({
        ...current, [summary.caseId]: {
          workflow: summary,
          trace: current[summary.caseId]?.workflow.workflowRunId === summary.workflowRunId
            ? current[summary.caseId].trace : undefined,
        },
      }));
      if (kind === 'review') {
        setView('agents');
        setNotification({ kind: 'success', text: 'Review finished. Results are saved.' });
      } else {
        setTraceReload((count) => count + 1);
        setNotification({ kind: 'success', text: 'Human decision recorded.' });
      }
    } catch (error) {
      setNotification({ kind: 'error', text: messageFor(error) });
      if (kind === 'human') setTraceReload((count) => count + 1);
    } finally {
      actionLock.current = false;
      setActivity(null);
    }
  }

  function runReview() {
    if (!entry) return;
    const parsed = startReviewRequestSchema.safeParse({ autonomyMode: mode, simulation: simulation ?? undefined });
    if (!parsed.success) {
      setNotification({ kind: 'error', text: 'Check the selected autonomy and simulation options.' });
      return;
    }
    void perform('review', () => api.runReview(entry.id, parsed.data));
  }

  function submitReview(input: HumanReviewRequest) {
    if (workflow?.state !== 'AWAITING_HUMAN_REVIEW') return;
    void perform('human', () => api.submitReview(workflow.workflowRunId, input));
  }

  function openView(next: View) {
    setView(next);
    workspace.current?.scrollIntoView({ block: 'nearest' });
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span><div><strong>CaseDesk</strong><small>Review workspace</small></div></div>
        <nav className="main-navigation" aria-label="Workspace navigation">
          <p>Workspace</p>
          {views.map(({ id, navigation, icon }) => <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => openView(id)}><Glyph>{icon}</Glyph>{navigation}</button>)}
        </nav>
        <div className="sidebar-bottom">
          <div className="environment"><span className="tile-icon green"><Glyph>◇</Glyph></span><div><strong>Synthetic workspace</strong><small>Assessment data only</small></div></div>
          <div className="operator"><span className="operator-avatar">SR</span><div><strong>Synthetic reviewer</strong><small>Demo workstation</small></div></div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar"><div className="breadcrumbs"><span>Operations</span><span aria-hidden="true">/</span><strong>Onboarding</strong></div>
          <Badge value={health === 'ok' ? 'LOW' : health === 'checking' ? 'RUNNING' : 'FAILED'}
            label={health === 'ok' ? 'Service operational' : health === 'checking' ? 'Checking service' : 'Service unavailable'} />
        </header>
        <main className="dashboard">
          <header className="page-heading">
            <div><h1>Onboarding cases</h1><p>Review synthetic applications, run agent checks, and record decisions.</p></div>
            <button className="button primary create-button" disabled={busy} onClick={() => setShowCreate(true)}><Glyph>＋</Glyph>New case</button>
          </header>
          <section className="metrics" aria-label="Workspace overview">
            <Metric label="Synthetic cases" count={cases.length} detail="Applications in the case queue" icon="▤" tone="green" />
            <Metric label="Screening flags" count={cases.filter(hasScreeningFlag).length} detail="Cases with PEP or sanctions indicators" icon="⚑" tone="amber" />
            <Metric label="Awaiting review" count={Object.values(records).filter(({ workflow: run }) => run.state === 'AWAITING_HUMAN_REVIEW').length} detail="Among loaded workflow runs" icon="◷" tone="blue" />
          </section>
          <div className="dashboard-grid">
            <CaseQueue cases={cases} selectedId={selectedId} workflows={Object.fromEntries(Object.entries(records).map(([key, item]) => [key, item.workflow]))}
              loading={casesLoading} disabled={busy} error={casesError} onSelect={changeCase} onReload={() => {
                setCasesLoading(true);
                setCasesError('');
                setHealth('checking');
                setReload((count) => count + 1);
              }} />
            <section className="workspace panel" ref={workspace} aria-label="Selected case workspace">
              {entry ? <>
                <header className="workspace-header">
                  <div className="case-title"><span className="case-avatar">{initials(entry.customer.fullName)}</span><div>
                    <h2>{entry.customer.fullName}</h2><p>Synthetic case <span aria-hidden="true">·</span> <code title={entry.id}>{entry.id.slice(-8).toUpperCase()}</code></p>
                  </div></div>
                  <Badge value={activity === 'review' ? 'RUNNING' : workflow?.state ?? 'PENDING'}
                    label={activity === 'review' ? 'Review running' : workflow ? undefined : 'Ready for review'} />
                </header>
                <nav className="view-navigation" aria-label="Selected case views">
                  {views.map(({ id, label }) => <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
                    {label}{id === 'agents' && record?.trace && <span className="count">{record.trace.results.length}</span>}
                  </button>)}
                </nav>
                {notification && <div className="workspace-notice"><Notice kind={notification.kind}>{notification.text}</Notice></div>}
                {restoreError && <div className="workspace-notice"><Notice kind="error">{restoreError} <button className="inline-button" onClick={() => { setRestoreError(''); setRestoreRetry((count) => count + 1); }}>Retry workflow lookup</button></Notice></div>}
                {record?.traceError && <div className="workspace-notice"><Notice kind="error">Could not load the execution trace. {record.traceError} <button className="inline-button" onClick={() => setTraceReload((count) => count + 1)}>Retry trace</button></Notice></div>}
                <div className={`workspace-content ${view === 'trace' ? 'full-width' : ''}`}>
                  {view === 'case' && <CaseDetails entry={entry} />}
                  {view !== 'case' && waitingForTrace && <Notice>Loading saved execution results…</Notice>}
                  {view === 'agents' && !waitingForTrace && <AgentFindings trace={record?.trace} />}
                  {view === 'trace' && !waitingForTrace && <WorkflowTrace trace={record?.trace} />}
                  {view !== 'trace' && <aside className="review-sidebar" aria-label="Review controls and outcome">
                    <ReviewSetup mode={mode} onMode={setMode} simulation={simulation} onSimulation={setSimulation}
                      running={activity === 'review'} disabled={busy} onRun={runReview} />
                    {workflow && <ReviewOutcome workflow={workflow} />}
                    {workflow?.state === 'AWAITING_HUMAN_REVIEW' && !workflow.humanReview &&
                      <HumanReviewForm key={workflow.workflowRunId} workflow={workflow} disabled={busy} submitting={activity === 'human'} onSubmit={submitReview} />}
                  </aside>}
                </div>
              </> : <div className="empty workspace-empty"><span className="tile-icon green"><Glyph>▤</Glyph></span><h2>{casesLoading ? 'Loading cases' : 'Select a case'}</h2><p>{casesLoading ? 'Connecting to the synthetic case queue…' : 'Case information and review controls will appear here.'}</p></div>}
            </section>
          </div>
        </main>
      </div>
      {showCreate && <CreateCaseDialog onClose={() => setShowCreate(false)} onCreated={(created) => {
        setCases((current) => [...current, created]);
        changeCase(created.id);
        setShowCreate(false);
        setNotification({ kind: 'success', text: 'Synthetic case created.' });
      }} />}
    </div>
  );
}
