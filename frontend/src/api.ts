import {
  executionTraceSchema, healthResponseSchema, onboardingCaseSchema, workflowSummarySchema,
} from '@onboarding/shared';
import type { HumanReviewRequest, OnboardingCaseInput, StartReviewRequest } from '@onboarding/shared';

function errorMessage(payload: unknown, status: number): string {
  if (payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string') {
    const fields = 'issues' in payload && Array.isArray(payload.issues)
      ? payload.issues.flatMap((issue: unknown) => {
        if (issue && typeof issue === 'object' && 'path' in issue && Array.isArray(issue.path)) {
          return issue.path.map(String).join('.') || 'Case';
        }
        return [];
      })
      : [];
    return fields.length ? `${payload.error}. Check ${[...new Set(fields)].join(', ')}.` : payload.error;
  }
  return `The request failed (HTTP ${status}).`;
}

async function request<T>(path: string, schema: { parse(value: unknown): T }, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, options);
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    throw new Error('Could not reach the review service. Check the connection and try again.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessage(payload, response.status));
  try {
    return schema.parse(payload);
  } catch {
    throw new Error('The review service returned an unexpected response.');
  }
}

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const casesSchema = onboardingCaseSchema.array();

export const api = {
  health: (signal?: AbortSignal) => request('/health', healthResponseSchema, { signal }),
  listCases: (signal?: AbortSignal) => request('/cases', casesSchema, { signal }),
  createCase: (input: OnboardingCaseInput) => request('/cases', onboardingCaseSchema, post(input)),
  runReview: (id: string, input: StartReviewRequest) =>
    request(`/cases/${encodeURIComponent(id)}/review`, workflowSummarySchema, post(input)),
  workflow: (id: string, signal?: AbortSignal) =>
    request(`/workflows/${encodeURIComponent(id)}`, workflowSummarySchema, { signal }),
  trace: (id: string, signal?: AbortSignal) =>
    request(`/workflows/${encodeURIComponent(id)}/trace`, executionTraceSchema, { signal }),
  submitReview: (id: string, input: HumanReviewRequest) =>
    request(`/workflows/${encodeURIComponent(id)}/human-review`, workflowSummarySchema, post(input)),
};

export function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected error occurred.';
}
