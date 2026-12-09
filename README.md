# Multi-Agent Banking Onboarding Case Reviewer

CaseDesk is a local assessment prototype for reviewing **synthetic banking onboarding cases**. It checks document completeness, identity consistency, and simulated screening and source-of-funds indicators. It gives a reviewer a recommendation with evidence and a trace of how the workflow reached it.

The dashboard supports case search, case details, JSON case creation, both autonomy modes, workflow execution, agent findings, failure simulations, and synthetic human review. The project performs local case and workflow operations. It does not open accounts, move money, file reports, or query real identity or sanctions services.

## Technology stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, and CSS |
| API and orchestration | Node.js 24+, Express 5, and a TypeScript supervisor that runs agents in-process |
| Runtime validation | Zod 4 on API inputs, agent inputs and outputs, and dashboard API responses |
| Persistence | SQLite through Node's built-in `node:sqlite` |
| Tests and development | Vitest 4, npm workspaces, `concurrently`, and `tsx` |

[`package-lock.json`](package-lock.json) pins dependency versions. All three workspaces use the shared strict TypeScript configuration.

## Local setup

Install **Node.js 24 or later** with npm. Use a current browser to open the dashboard. SQLite comes with Node for this project. If cloning from GitHub, use an account with access to the repository.

```sh
git clone https://github.com/Hambirth/multi-agent-onboarding-reviewer.git
cd multi-agent-onboarding-reviewer
npm ci
npm run db:seed
npm run dev
```

Open [the Vite dashboard](http://127.0.0.1:5173/). Vite proxies `/api` to Express at port 3001 by default. Both services bind to loopback. From the queue, select a case and choose an autonomy mode, then click **Run Review**. Inspect **Agent findings** for evidence and **Execution trace** for attempts, failures, and policy events. When the run is awaiting human review, submit a synthetic decision with a reason.

For the built application, stop the development process if it is already using the backend port, then run the following from the repository root.

```sh
npm run build
npm start
```

Express serves the built frontend and API from [port 3001](http://127.0.0.1:3001/) with the default configuration.

### Environment and local database

Defaults work without a local `.env`. To override them, copy [`.env.example`](.env.example) to `.env` at the repository root and edit the copy. Use `cp .env.example .env` in a POSIX shell or `Copy-Item .env.example .env` in PowerShell.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | Express port and target for the Vite API proxy. Vite itself uses port 5173. |
| `SQLITE_PATH` | `data/onboarding.sqlite` | Absolute SQLite filename or a path relative to the backend workspace. The default file is `backend/data/onboarding.sqlite`. |

The server and seed command initialize the database schema when they open it. `npm run db:seed` inserts the five cases using stable IDs. A repeat seed inserts only missing IDs and preserves existing records. Older seed records can lack the document claims used by current checks. To see the latest fixtures without overwriting old data, choose a new SQLite path under the ignored `backend/data/` directory, then seed again.

### Synthetic cases

Fresh seed data produces the expected routing below. In human approval mode, every row awaits a human review.

| Case | What it demonstrates | Expected result in exception-only mode |
| --- | --- | --- |
| Avery Example | Complete documents, matching claims, and low risk | `APPROVE`, synthetic review completes |
| Blair Example | Missing proof of address and source-of-funds documents | `MANUAL_REVIEW`, awaits human review |
| Casey Example | Declared name conflicts with the identity record | `MANUAL_REVIEW`, awaits human review |
| Devon Example | Synthetic PEP indicator on a company case with registration evidence | `MANUAL_REVIEW`, awaits human review |
| Ellis Example | Potential simulated sanctions match | `MANUAL_REVIEW`, awaits human review |

## Architecture

```mermaid
flowchart LR
    UI["CaseDesk React dashboard"] --> API["Express API"]
    API --> SUP["TypeScript supervisor"]
    API --> HR["Human review controls"]
    API --> DB[("SQLite")]
    SUP --> DOC["Document completeness"]
    SUP --> ID["Identity consistency"]
    SUP --> RISK["Synthetic risk indicators"]
    DOC --> AGG["Validated reviewer results"]
    ID --> AGG
    RISK --> AGG
    AGG --> REC["Recommendation agent"]
    REC -.-> MOCK["Mock summary provider"]
    REC --> POL["Deterministic autonomy policy"]
    SUP -->|Unavailable required result| POL
    SUP -->|Case evidence and reviewer results| POL
    POL -->|Policy decision and rationale| DB
    SUP -->|Results and audit events| DB
    HR -->|Validated decision and audit event| DB
```

### Project structure

```text
.
├── .env.example
├── package.json and package-lock.json
├── tsconfig.base.json
├── frontend/
│   ├── index.html and vite.config.ts
│   └── src/
│       ├── main.tsx, app.tsx, api.ts, ui.tsx, style.css
│       └── components/       Case queue, creation, review, findings, trace
├── backend/
│   ├── src/
│   │   ├── server.ts, app.ts, config.ts
│   │   ├── agents/           Agent factories, runner, mock provider
│   │   ├── database/         SQLite schema, repositories, fixtures, seed
│   │   ├── orchestrator/     Supervisor and bounded attempts
│   │   ├── policies/         Deterministic checks and approval policy
│   │   └── routes/           Health, case, workflow, and human review APIs
│   └── tests/                Agent, policy, API, migration, and persistence tests
└── shared/src/               Zod request and response contracts and inferred types
```

### Agents and structured communication

| Agent | Goal and responsibility | Input | Output |
| --- | --- | --- | --- |
| Document Completeness | Identify document gaps. Check required categories, company registration where applicable, and expiration dates. | `AgentInput` | `ReviewResult` with completeness or exception findings and document references |
| Identity Consistency | Confirm that declared identity information agrees with supplied claims. Compare normalized names and addresses and the date of birth. | `AgentInput` | `ReviewResult` with match, mismatch, or missing-evidence findings |
| Risk Indicator | Surface synthetic PEP, potential sanctions, and source-of-funds issues. Check funding claims against the declaration and assign severity. | `AgentInput` | `ReviewResult` with risk level and supporting findings |
| Recommendation | Propose a review outcome backed by the three reviewer results. Verify result identity and cite the corresponding findings. | `RecommendationInput` with case ID, workflow run ID, and reviewer results | `RecommendationResult` with recommendation, findings, finding references, and optional simulated summary |

The common `Agent<Input, Output>` interface specifies an identifier, name, goal, responsibility, and asynchronous `execute` method. The first three agents receive the same `AgentInput`, which carries the synthetic case, autonomy mode, and workflow run ID. They work independently. The supervisor alone passes their validated outputs to the Recommendation Agent.

The base result carries execution status, elapsed time, findings, evidence, and error details when execution fails. Findings contain a code, a short explanation, a severity, and evidence references. Reviewer results additionally carry the agent, case, and run identifiers and aggregate risk. The Recommendation Agent cites source findings by reviewer ID, index, and code. The persisted trace exposes the base results and audit references. The workflow summary separately stores the original AI proposal and guarded recommendation.

The included recommendation rules emit `APPROVE` or `MANUAL_REVIEW`. The shared recommendation contract also allows `REJECT`, and human reviewers can reject a case. The mock provider receives the already-computed recommendation and finding codes, and returns an optional narrative. It does not call a model or make the decision.

### Supervisor, retries, and failure handling

1. The supervisor loads and validates the case, creates a workflow ID, and records `PENDING` and `RUNNING`.
2. It runs the first three agents in parallel using `Promise.allSettled`. It validates their output shape and provenance and persists each final agent result as it settles.
3. When all required results are available, it runs the Recommendation Agent and checks its output and evidence references. It then records `ANALYSIS_COMPLETE` and applies the deterministic autonomy policy.
4. An unavailable required reviewer or recommender produces `MANUAL_REVIEW`. The trace records `FAILED` before the policy routes the run to `AWAITING_HUMAN_REVIEW`. Successful results from other agents remain available.

The default timeout is **one second per attempt**. Retryable exceptions, timeouts, malformed output, and failures explicitly marked transient can use **two retries** after the initial attempt, with default delays of 25 ms and 50 ms. Results that arrive after their deadline are discarded. Cooperative agents receive an abort signal. Business findings such as missing documents do not trigger technical retries. An explicitly terminal failure stops immediately.

### Workflow state and termination

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> RUNNING
    PENDING --> FAILED
    RUNNING --> ANALYSIS_COMPLETE
    RUNNING --> FAILED
    ANALYSIS_COMPLETE --> FAILED
    ANALYSIS_COMPLETE --> AWAITING_HUMAN_REVIEW
    ANALYSIS_COMPLETE --> COMPLETED: Policy allows synthetic auto-completion
    FAILED --> AWAITING_HUMAN_REVIEW: Escalation policy
    AWAITING_HUMAN_REVIEW --> COMPLETED: Human approval or rejection
    AWAITING_HUMAN_REVIEW --> ADDITIONAL_INFORMATION_REQUIRED: Human requests information
    COMPLETED --> [*]
    ADDITIONAL_INFORMATION_REQUIRED --> [*]
```

`AWAITING_HUMAN_REVIEW` ends automatic processing and waits for a human submission. `COMPLETED` and `ADDITIONAL_INFORMATION_REQUIRED` are terminal for that run. A new evaluation can be started as a new run. Transitions use an explicit allow-list and compare the expected state during writes. Human decisions are written atomically with the audit event and state change, with one decision per run.

### Autonomy and decision boundaries

- **`HUMAN_APPROVAL_REQUIRED`** is the default. A clean recommendation still routes to a human.
- **`EXCEPTION_ONLY`** automatically completes a synthetic review only if all three verified reviewer results belong to the current case and run, the mandatory document, identity and risk checks establish a clean low-risk result, the cited findings and evidence match, and the validated recommendation is `APPROVE`. Exceptions, incomplete results, or uncertainty route to a human.

The deterministic policy independently rechecks the synthetic case evidence. It stores policy version `onboarding-autonomy-v2`, the autonomy mode, the routing action, approval eligibility, and reason codes. Human approval requires eligibility under the current policy and a fresh check of the case evidence. A pending review evaluated under an older policy needs a new run before approval. Existing decisions and evaluations remain auditable.

`aiRecommendation`, guarded `recommendation`, `policyDecision`, and `humanReview` remain separate. A clean recommendation or completed workflow is an analysis outcome within the synthetic prototype. There are no account-opening or transaction executors.

## SQLite schema and trace

| Table | Key relationships and stored data |
| --- | --- |
| `onboarding_cases` | Case ID, validated case JSON, creation and update timestamps. JSON holds profile, identity, address, occupation, funding, screening flags, and document claims. |
| `workflow_runs` | Run ID and case foreign key. Stores state, autonomy mode, AI proposal, guarded recommendation, versioned policy JSON, and timestamps. |
| `agent_results` | Result ID and run foreign key. Stores agent name, status, findings and evidence JSON, duration, sanitized failure details, and timestamp. |
| `audit_logs` | Event ID, case ID, and related workflow ID. Stores attempt numbers, state changes, elapsed times, retries, result and finding references, policy decisions, and linked human-review events. |
| `human_reviews` | Review ID and run foreign key. Stores synthetic reviewer identity, decision, reason, and timestamp. A partial unique index prevents duplicate current submissions. |

See [the schema](backend/src/database/schema.ts) and [the workflow repository](backend/src/database/workflows.ts). The connection enables foreign keys. Schema initialization includes a tested migration for older workflow and review tables. Application data is written through prepared statements. Human-review reasons remain in the review record and are linked by ID from the audit event.

## API

Use the dashboard's origin or the Express origin. POST bodies use `Content-Type: application/json`. Case creation and workflow inputs are defined in [`shared/src/onboarding.ts`](shared/src/onboarding.ts).

| Endpoint | Request | Successful response and common errors |
| --- | --- | --- |
| `GET /api/health` | No body | `200 {"status":"ok"}`, or `503` when the database check fails |
| `GET /api/cases` | No body | `200` with an array of cases |
| `GET /api/cases/:id` | Case ID | `200` with the case, or `404` |
| `POST /api/cases` | Synthetic case matching `onboardingCaseInputSchema` | `201` with the created case and `Location`; `400` for invalid input, `413` for an oversized body |
| `POST /api/cases/:id/review` | Optional `autonomyMode` and `simulation` | Runs the workflow and returns `201` with its summary and `Location`; `400` for an invalid request, `404` for an unknown case |
| `GET /api/workflows/:id` | Workflow run ID | `200` with state, mode, recommendations, policy, timestamps and human review, or `404` |
| `GET /api/workflows/:id/trace` | Workflow run ID | `200` with summary fields, agent results and ordered audit events, or `404` |
| `POST /api/workflows/:id/human-review` | `decision` and a 1–1,000 character reason after trimming | `201` with updated summary; `400` for invalid input, `404` for an unknown run, `409` for duplicate submissions, an invalid state, or blocked approval |

The case creation dialog provides editable example JSON and accepts a JSON file. The server assigns the case ID and timestamps. For a retry demonstration, send the following review body. It simulates malformed risk-agent output on the first two attempts and then permits normal execution.

```json
{
  "autonomyMode": "HUMAN_APPROVAL_REQUIRED",
  "simulation": { "agentId": "risk", "mode": "MALFORMED_OUTPUT", "attempts": 2 }
}
```

Supported simulation agents are `documents`, `identity`, `risk`, and `recommendation`. Modes are `FAILURE`, `TRANSIENT_FAILURE`, `MALFORMED_OUTPUT`, and `TIMEOUT`. The attempt count is 1–3. Human review accepts `APPROVE`, `REJECT`, or `REQUEST_ADDITIONAL_INFORMATION`. The server records the fixed assessment identity `synthetic-assessment-reviewer`; requests do not supply an identity.

## Verification

```sh
npm test
npm run build
```

The submission verification used a clean temporary copy of implementation commit `7e7d366` with Node.js 24.22.3 and npm 11.6.2.

| Check | Observed result |
| --- | --- |
| Clean install | `npm ci` succeeded using the tracked lockfile. |
| Database initialization and seeding | First seed inserted 5 cases. The second inserted 0. The API listed 5 cases. |
| Vitest | 52 passed, 0 failed across 8 test files. |
| Production build | Shared, backend, and frontend workspaces built successfully. Rollup emitted two non-blocking warnings about annotations in Zod. |
| Built application | `npm start` served the dashboard and health endpoint with HTTP 200. The clean exception-only case completed, the potential sanctions case escalated, and human approval preserved the original AI recommendation and added an audit event. |

The Vitest suite covers agent findings and recommendation provenance, successful and failed orchestration, bounded retries, discarded late results, both autonomy modes, unsafe approvals, duplicate review submissions, invalid API requests, migrations, and reopening SQLite to retrieve persisted decisions and audit events. Tests use synthetic fixtures, mock AI, and isolated SQLite databases. The repository has no lint script or automated browser test suite.

## Assumptions and known limitations

- The evaluation assumes fictional records and prestructured document claims. It does not parse or verify image files, contact issuers, or verify the authenticity of applicant evidence. Dates are compared as UTC calendar dates.
- PEP and sanctions values are supplied simulation flags. The prototype does not determine a real person's regulatory status or conduct actual KYC or AML screening.
- Review execution is synchronous from the caller's perspective and runs in one server process. There is no durable worker queue, restart recovery, workflow replay or job-level idempotency key. An interrupted run may require a new evaluation. Timeouts stop the supervisor waiting and signal cooperative cancellation; they do not preempt arbitrary synchronous work.
- SQLite is local and the dashboard remembers the latest workflow ID per case in browser session storage. The API can retrieve a run by ID. The dashboard has no cross-session history or review queue shared across users.
- Human review uses a fixed synthetic identity. The application lacks authentication, role separation, multi-tenancy, case resubmission within a run, and production-grade audit access controls. `ADDITIONAL_INFORMATION_REQUIRED` records a request; it does not contact the applicant.

## Security considerations

### Implemented safeguards

- The dashboard labels operations as synthetic and includes fictional seed cases. Keep real customer information out of the prototype.
- Zod validates incoming requests, persisted case shapes, agent inputs and outputs, and frontend responses. The policy additionally checks run and case IDs, mandatory evidence, and the consistency of approval findings.
- Runtime data uses parameterized SQL. Foreign keys, state checks, transactions, and uniqueness constraints protect workflow and human-review relationships.
- Agent attempts are bounded and the deterministic policy defaults to human review when required checks are unavailable, inconsistent, or elevated. Synthetic PEP and potential sanctions indicators require review.
- Audit events capture state, attempts, reasons, policy version, and reviewer decision references. The workflow audit avoids copying the full case, raw provider errors, or the human review's reason text into events. Detailed case and result payloads and the review reason still reside locally in SQLite and may be returned by local APIs.
- Both servers bind to loopback. The mock provider needs no API keys. The example environment file contains local settings, and local `.env` files and default database files are ignored.

### Production requirements

A production deployment would require a separate security and risk review before handling customer information.

| Area | Future controls |
| --- | --- |
| Secrets management | Use an approved secret store, least-privilege service credentials, rotation, and automated secret scanning. |
| Authentication and RBAC | Use verified identities, enforce case-level authorization, separate reviewer and operator roles, and apply stronger approvals where needed. |
| Encryption | Enforce TLS in transit, managed encryption at rest, secure backup storage, and key management. |
| Sensitive data redaction | Classify fields, minimize collection and retention, redact logs and traces, and restrict access to evidence and reviewer notes. |
| KYC and AML integrations | Use authorized providers, verified source provenance, review procedures for inconclusive matches, and documented integration ownership. |
| Prompt injection protection | Treat documents and provider content as untrusted, isolate them from instructions and credentials, constrain outputs with schemas, and deny direct action access. Current mock summaries do not process free-form applicant data. |
| Monitoring and incident response | Track approval and escalation rates, failures, timeouts, and drift. Add alerting, audit retention and tamper protection, incident playbooks, and recovery drills. |

## Productionisation and safe progression of autonomy

1. **Start with human approval.** Establish reviewer roles, case access, monitoring, data retention, and operational ownership. Move runs to durable jobs with safe retry and reconciliation, and test backup and recovery before expanding access.
2. **Evaluate in shadow mode.** Compare policy proposals with independently recorded reviewer decisions on approved test data. Measure false approvals, missed escalations, incomplete evidence, reliability, and reviewer overrides. Keep outcomes advisory while measuring them.
3. **Restrict any pilot to proven low-risk cases.** Define eligibility and rollback criteria, require risk-owner approval for policy changes, version policies, and route uncertain, elevated, failed or previously untested cases to humans.
4. **Separate any future execution service.** Add an independently authorized command boundary with idempotency, limits, separation of duties, and a kill switch. Give no agent or model direct write access to banking actions. Review audit evidence and rollback readiness before increasing autonomy.

## AI tool disclosure

The **Codex desktop application** was used for AI-assisted development of this repository.

## Author's architectural and implementation decisions

_Reserved for the author's own architectural decisions, implementation trade-offs, rationale, and actual contributions._
