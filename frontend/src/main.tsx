import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { healthResponseSchema } from '@onboarding/shared';
import type { HealthResponse } from '@onboarding/shared';
import './style.css';

const statusText = {
  checking: 'Checking API status…',
  ok: 'API and database operational',
  unavailable: 'API or database unavailable',
};

function App() {
  const [status, setStatus] = useState<HealthResponse['status'] | 'checking'>('checking');

  useEffect(() => {
    const request = new AbortController();

    async function checkHealth() {
      try {
        const response = await fetch('/api/health', { signal: request.signal });
        const health = healthResponseSchema.parse(await response.json());
        if (!request.signal.aborted) setStatus(response.ok ? health.status : 'unavailable');
      } catch {
        if (!request.signal.aborted) setStatus('unavailable');
      }
    }

    void checkHealth();
    return () => request.abort();
  }, []);

  return (
    <main>
      <h1>Multi-Agent Banking Onboarding Case Reviewer</h1>
      <p role="status">{statusText[status]}</p>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('The React root element is missing.');
createRoot(root).render(<StrictMode><App /></StrictMode>);
