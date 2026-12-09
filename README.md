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
