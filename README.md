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
