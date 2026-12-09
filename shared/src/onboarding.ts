import { z } from 'zod';

const text = z.string().trim().min(1);
const date = z.iso.date();
const timestamp = z.iso.datetime();
const caseId = z.uuid();
const addressSchema = z.strictObject({
  line1: text,
  city: text,
  postalCode: text,
  country: z.string().regex(/^[A-Z]{2}$/),
});

export const onboardingCaseInputSchema = z.strictObject({
  customer: z.strictObject({
    fullName: text,
    email: z.email(),
  }),
  identity: z.strictObject({
    fullName: text,
    dateOfBirth: date,
    documentNumber: text,
    issuingCountry: z.string().regex(/^[A-Z]{2}$/),
  }),
  address: addressSchema,
  occupation: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('EMPLOYMENT'), employer: text, jobTitle: text }),
    z.strictObject({ kind: z.literal('COMPANY'), companyName: text, registrationNumber: text }),
    z.strictObject({ kind: z.literal('OTHER'), description: text }),
  ]),
  documents: z.array(z.strictObject({
    kind: z.enum(['IDENTITY', 'PROOF_OF_ADDRESS', 'SOURCE_OF_FUNDS', 'COMPANY_REGISTRATION']),
    reference: text,
    expiresOn: date.nullable(),
    claims: z.strictObject({
      fullName: text.optional(),
      dateOfBirth: date.optional(),
      address: addressSchema.optional(),
      sourceOfFundsCategory: text.optional(),
    }).optional(),
  })),
  sourceOfFunds: z.strictObject({ category: text, description: text }).nullable().default(null),
  syntheticScreening: z.strictObject({
    pep: z.enum(['NO_INDICATOR', 'INDICATOR']),
    sanctions: z.enum(['NO_MATCH', 'POTENTIAL_MATCH']),
  }),
});

export const onboardingCaseSchema = onboardingCaseInputSchema.extend({
  id: caseId,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const riskLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH']);
export const recommendationSchema = z.enum(['APPROVE', 'REJECT', 'MANUAL_REVIEW']);
export const autonomyModeSchema = z.enum(['HUMAN_APPROVAL_REQUIRED', 'EXCEPTION_ONLY']);
export const reviewSimulationSchema = z.strictObject({
  agentId: z.enum(['documents', 'identity', 'risk', 'recommendation']),
  mode: z.enum(['FAILURE', 'TRANSIENT_FAILURE', 'MALFORMED_OUTPUT', 'TIMEOUT']),
  attempts: z.number().int().min(1).max(3).default(3),
});
export const startReviewRequestSchema = z.strictObject({
  autonomyMode: autonomyModeSchema.default('HUMAN_APPROVAL_REQUIRED'),
  simulation: reviewSimulationSchema.optional(),
});
export const agentStatusSchema = z.enum(['SUCCEEDED', 'FAILED', 'SKIPPED']);
export const workflowStateSchema = z.enum([
  'PENDING', 'RUNNING', 'ANALYSIS_COMPLETE', 'AWAITING_HUMAN_REVIEW', 'ADDITIONAL_INFORMATION_REQUIRED', 'COMPLETED', 'FAILED',
]);

const evidenceSchema = z.strictObject({ source: text, reference: text, detail: text });

export const agentFindingSchema = z.strictObject({
  code: text,
  summary: text,
  riskLevel: riskLevelSchema,
  evidence: z.array(evidenceSchema),
});

export const agentInputSchema = z.strictObject({
  workflowRunId: z.uuid(),
  onboardingCase: onboardingCaseSchema,
  autonomyMode: autonomyModeSchema,
});

export const agentResultSchema = z.strictObject({
  agentName: text,
  status: agentStatusSchema,
  findings: z.array(agentFindingSchema),
  evidence: z.array(evidenceSchema),
  durationMs: z.number().int().nonnegative(),
  error: z.strictObject({ code: text, message: text }).optional(),
}).superRefine((result, context) => {
  if ((result.status === 'FAILED') !== (result.error !== undefined)) {
    context.addIssue({
      code: 'custom',
      path: ['error'],
      message: 'Error details are required for FAILED results and omitted for other statuses.',
    });
  }
});

export const humanReviewRequestSchema = z.strictObject({
  decision: z.enum(['APPROVE', 'REJECT', 'REQUEST_ADDITIONAL_INFORMATION']),
  reason: text.max(1000),
});

export const humanReviewSchema = humanReviewRequestSchema.extend({
  reviewId: text,
  reviewerId: text,
  timestamp,
});

export const policyDecisionSchema = z.strictObject({
  version: text,
  autonomyMode: autonomyModeSchema,
  action: z.enum(['AUTO_COMPLETE', 'HUMAN_REVIEW']),
  humanApprovalAllowed: z.boolean(),
  reasons: z.array(z.enum([
    'HUMAN_APPROVAL_REQUIRED', 'ALL_AUTOMATIC_CHECKS_PASSED', 'REQUIRED_REVIEW_UNAVAILABLE',
    'DOCUMENT_CHECK_EXCEPTION', 'IDENTITY_CHECK_EXCEPTION', 'RISK_CHECK_EXCEPTION',
    'RECOMMENDATION_UNAVAILABLE', 'RECOMMENDATION_NOT_APPROVE', 'RECOMMENDATION_INCONSISTENT',
  ])).min(1),
});

export const workflowSummarySchema = z.strictObject({
  workflowRunId: z.uuid(),
  caseId,
  state: workflowStateSchema,
  autonomyMode: autonomyModeSchema,
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  recommendation: recommendationSchema.nullable(),
  aiRecommendation: recommendationSchema.nullable(),
  policyDecision: policyDecisionSchema.nullable(),
  humanReview: humanReviewSchema.nullable(),
});

export const workflowEventSchema = z.strictObject({
  workflowRunId: z.uuid(),
  agentName: text.nullable(),
  event: z.enum(['STATE_CHANGED', 'ATTEMPT_STARTED', 'ATTEMPT_FINISHED', 'RETRY_SCHEDULED', 'RESULT_SAVED', 'RECOMMENDATION_GUARDED', 'POLICY_EVALUATED', 'HUMAN_REVIEW_RECORDED']),
  attempt: z.number().int().min(1).max(3).nullable(),
  status: z.union([workflowStateSchema, agentStatusSchema, z.literal('RETRYING')]),
  timestamp,
  durationMs: z.number().int().nonnegative().nullable(),
  resultId: z.uuid().nullable(),
  findingIndexes: z.array(z.number().int().nonnegative()),
  reason: text.nullable(),
  autonomyMode: autonomyModeSchema.optional(),
  policyDecision: policyDecisionSchema.optional(),
  humanReview: humanReviewSchema.pick({ reviewId: true, reviewerId: true, decision: true }).optional(),
});

export const executionTraceSchema = workflowSummarySchema.extend({
  results: z.array(agentResultSchema.safeExtend({ resultId: text })),
  events: z.array(workflowEventSchema),
});

export type OnboardingCaseInput = z.infer<typeof onboardingCaseInputSchema>;
export type OnboardingCase = z.infer<typeof onboardingCaseSchema>;
export type AgentInput = z.infer<typeof agentInputSchema>;
export type AgentResult = z.infer<typeof agentResultSchema>;
export type AgentFinding = z.infer<typeof agentFindingSchema>;
export type AgentStatus = z.infer<typeof agentStatusSchema>;
export type RiskLevel = z.infer<typeof riskLevelSchema>;
export type Recommendation = z.infer<typeof recommendationSchema>;
export type WorkflowState = z.infer<typeof workflowStateSchema>;
export type AutonomyMode = z.infer<typeof autonomyModeSchema>;
export type ReviewSimulation = z.infer<typeof reviewSimulationSchema>;
export type StartReviewRequest = z.input<typeof startReviewRequestSchema>;
export type ExecutionTrace = z.infer<typeof executionTraceSchema>;
export type WorkflowSummary = z.infer<typeof workflowSummarySchema>;
export type WorkflowEvent = z.infer<typeof workflowEventSchema>;
export type PolicyDecision = z.infer<typeof policyDecisionSchema>;
export type HumanReviewRequest = z.infer<typeof humanReviewRequestSchema>;
export type HumanReview = z.infer<typeof humanReviewSchema>;
