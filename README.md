# Multi-Agent Banking Onboarding Case Reviewer

Requires Node.js 24 or later and npm. From the repository root:

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:5173. Vite forwards `/api` requests to Express on port 3001 by default. Copy `.env.example` to `.env` to override settings. Relative SQLite paths resolve from the backend workspace.

```sh
npm test
npm run build
npm start
```

After building, Express serves the built frontend and the API at http://127.0.0.1:3001. `GET /api/health` returns HTTP 200 with `{"status":"ok"}` when SQLite responds and HTTP 503 with `{"status":"unavailable"}` when the SQLite query fails.

The backend reserves directories for future TypeScript agents, orchestration, services and policies.

## Synthetic onboarding cases

The backend initializes its SQLite tables when it opens the database. Run `npm run db:seed` to insert five synthetic cases. Running the seed again preserves existing rows.

| Endpoint | Response |
| --- | --- |
| `GET /api/cases` | List of stored onboarding cases |
| `GET /api/cases/:id` | One onboarding case, or HTTP 404 |
| `POST /api/cases` | New onboarding case and a `Location` header with HTTP 201, or validation details with HTTP 400 |

Send JSON matching `onboardingCaseInputSchema` in `shared/src/onboarding.ts` when creating cases. The server assigns the case ID and timestamps. Use synthetic data only.

## Workflow reviews

`POST /api/cases/:id/review` runs the analysis and returns HTTP 201 with the workflow summary and a `Location` header. Read the same summary from `GET /api/workflows/:id` and the persisted results and audit events from `GET /api/workflows/:id/trace`.

The request body is optional. A synthetic test can send `{"simulation":{"agentId":"risk","mode":"MALFORMED_OUTPUT","attempts":2}}` to fail the first two attempts and let the third execute normally. Supported modes are `FAILURE`, `TRANSIENT_FAILURE`, `MALFORMED_OUTPUT`, and `TIMEOUT`. The supervisor allows at most three attempts per agent. The default timeout is one second per attempt, with retry delays of 25 and 50 milliseconds.

Set `autonomyMode` to `HUMAN_APPROVAL_REQUIRED` (the default) or `EXCEPTION_ONLY`. The default always routes the run to `AWAITING_HUMAN_REVIEW`. Exception-only mode completes only a synthetic run with all mandatory checks clear and a validated `APPROVE` recommendation. Agent failure is recorded in the trace and escalated to a human with `MANUAL_REVIEW`.

`POST /api/workflows/:id/human-review` accepts a `decision` of `APPROVE`, `REJECT`, or `REQUEST_ADDITIONAL_INFORMATION` and a non-empty `reason`. Approval requires clear mandatory checks and rechecks the current case evidence. Each run accepts one human submission. A request for information moves the run to `ADDITIONAL_INFORMATION_REQUIRED`. The API records the synthetic assessment identity `synthetic-assessment-reviewer`. Production authentication is outside this assessment implementation.

Workflow summaries expose the original `aiRecommendation`, the guarded `recommendation`, the versioned `policyDecision`, and any `humanReview`. Completion is a local synthetic review state.

Rerun any pending review evaluated under an older policy before submitting human approval. Prior evaluations and decisions remain available in the audit history.
