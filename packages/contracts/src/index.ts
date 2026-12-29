import { z } from 'zod';

// ---- Roles & Authorization ----

export const OrgRoleSchema = z.enum([
  'owner',
  'billing_admin',
  'security_reviewer',
  'developer',
  'qa_engineer',
  'release_manager',
  'viewer',
]);
export type OrgRole = z.infer<typeof OrgRoleSchema>;

export const StaffRoleSchema = z.enum([
  'platform_admin',
  'billing_ops',
  'support_agent',
  'infra_ops',
  'security_response',
  'rule_reviewer',
]);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

// ---- Billing, Plans, Subscriptions, Usage & Spending (Section 26) ----

export const PlanTierSchema = z.enum(['free', 'developer', 'team', 'enterprise']);
export type PlanTier = z.infer<typeof PlanTierSchema>;

export const BillingIntervalSchema = z.enum(['month', 'year']);
export type BillingInterval = z.infer<typeof BillingIntervalSchema>;

export const CurrencyCodeSchema = z.enum(['INR', 'USD']);
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

export const SubscriptionStateSchema = z.enum([
  'FREE',
  'TRIALING',
  'CHECKOUT_PENDING',
  'ACTIVE',
  'PAST_DUE',
  'GRACE_RESTRICTED',
  'CANCEL_AT_PERIOD_END',
  'EXPIRED',
  'SUSPENDED',
  'CANCELLED',
]);
export type SubscriptionState = z.infer<typeof SubscriptionStateSchema>;

export const UsageMeterSchema = z.enum([
  'static_scans',
  'artifact_bytes',
  'device_minutes',
  'ai_inference_units',
  'telemetry_events',
  'storage_byte_days',
]);
export type UsageMeter = z.infer<typeof UsageMeterSchema>;

export const PlanFeaturesSchema = z.object({
  androidStaticAudit: z.boolean(),
  releaseComparison: z.boolean(),
  ciGate: z.boolean(),
  reportExportHtml: z.boolean(),
  reportExportJson: z.boolean(),
  runtimeDeviceLab: z.boolean(), // P1 planned
  flutterSdkIngest: z.boolean(), // P0/P1 planned
  privateRunner: z.boolean(), // P2 planned
});
export type PlanFeatures = z.infer<typeof PlanFeaturesSchema>;

export const PlanQuotasSchema = z.object({
  static_scans: z.number().int().nonnegative(),
  artifact_bytes: z.number().int().nonnegative(),
  device_minutes: z.number().int().nonnegative(),
  ai_inference_units: z.number().int().nonnegative(),
  telemetry_events: z.number().int().nonnegative(),
  storage_byte_days: z.number().int().nonnegative(),
  max_projects: z.number().int().positive(),
  max_seats: z.number().int().positive(),
  max_artifact_upload_bytes: z.number().int().positive(),
  retention_days: z.number().int().positive(),
});
export type PlanQuotas = z.infer<typeof PlanQuotasSchema>;

export const PriceVersionSchema = z.object({
  id: z.string(),
  planVersionId: z.string(),
  provider: z.string(),
  providerPriceRef: z.string(),
  currency: CurrencyCodeSchema,
  amountMinor: z.number().int().nonnegative(),
  interval: BillingIntervalSchema,
  taxNote: z.string(),
  active: z.boolean(),
});
export type PriceVersion = z.infer<typeof PriceVersionSchema>;

export const PlanCatalogItemSchema = z.object({
  planId: z.string(),
  tier: PlanTierSchema,
  name: z.string(),
  summary: z.string(),
  planVersionId: z.string(),
  versionNumber: z.number().int().positive(),
  features: PlanFeaturesSchema,
  plannedFeatures: z.array(z.string()),
  quotas: PlanQuotasSchema,
  prices: z.array(PriceVersionSchema),
  isPilotHypothesis: z.boolean(),
});
export type PlanCatalogItem = z.infer<typeof PlanCatalogItemSchema>;

export const CreateCheckoutSessionSchema = z.object({
  priceVersionId: z.string().min(1),
  provider: z.enum(['sandbox_fake', 'stripe_sandbox', 'razorpay_sandbox']).optional(),
  acceptedTerms: z.literal(true),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export const ChangePlanSchema = z.object({
  priceVersionId: z.string().min(1),
  confirmed: z.literal(true),
  reason: z.string().max(300).optional(),
});

export const CancelSubscriptionSchema = z.object({
  cancelAtPeriodEnd: z.boolean().default(true),
  confirmed: z.literal(true),
  reason: z.string().max(300).optional(),
});

export const UpdateSpendingPolicySchema = z.object({
  hardCapEnabled: z.boolean(),
  allowPaidOverage: z.boolean(),
  overageCapMinor: z.number().int().nonnegative().max(100_000_000),
  currency: CurrencyCodeSchema.default('INR'),
  softAlertThresholdsPct: z
    .array(z.number().int().min(1).max(100))
    .min(1)
    .max(5)
    .default([70, 90, 100]),
  maxStaticScansPerMonth: z.number().int().positive().nullable().optional(),
  maxArtifactBytesPerScan: z.number().int().positive().nullable().optional(),
});
export type UpdateSpendingPolicyInput = z.infer<typeof UpdateSpendingPolicySchema>;

export const UsageMeterSummarySchema = z.object({
  meter: UsageMeterSchema,
  included: z.number().int().nonnegative(),
  consumed: z.number().int().nonnegative(),
  reserved: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  utilizationPct: z.number().min(0),
  hardCap: z.number().int().nonnegative(),
});
export type UsageMeterSummary = z.infer<typeof UsageMeterSummarySchema>;

export const PreflightEstimateSchema = z.object({
  module: z.literal('android_static_audit'),
  estimatedMeters: z.object({
    static_scans: z.number().int().nonnegative(),
    artifact_bytes: z.number().int().nonnegative(),
  }),
  estimatedOverageMinor: z.number().int().nonnegative(),
  currency: CurrencyCodeSchema,
  allowed: z.boolean(),
  denialCode: z.string().nullable(),
  denialReason: z.string().nullable(),
  uncertaintyNote: z.string(),
});
export type PreflightEstimate = z.infer<typeof PreflightEstimateSchema>;

export const AuthorizationDenialSchema = z.object({
  dimension: z.enum(['identity_role', 'target_scope', 'entitlement', 'usage_budget', 'operational_safety']),
  code: z.string(),
  message: z.string(),
  recommendedAction: z.string(),
});
export type AuthorizationDenial = z.infer<typeof AuthorizationDenialSchema>;

// ---- Projects, Scopes, Releases, Artifacts, Runs, Findings, Coverage, Compare & Gate ----

export const PlatformSchema = z.enum(['android', 'ios', 'flutter', 'react_native']);
export type Platform = z.infer<typeof PlatformSchema>;

export const ScopeEnvironmentSchema = z.enum([
  'development',
  'staging',
  'production_observation',
  'public_insight',
]);
export type ScopeEnvironment = z.infer<typeof ScopeEnvironmentSchema>;

export const CreateProjectSchema = z.object({
  name: z.string().min(2).max(120),
  platform: PlatformSchema.default('android'),
  framework: z.enum(['native_android', 'flutter', 'react_native', 'native_ios', 'other']).default('flutter'),
  packageIdentifier: z
    .string()
    .min(3)
    .max(160)
    .regex(/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/, 'Must be a valid reverse-DNS package/bundle ID'),
  defaultEnvironment: ScopeEnvironmentSchema.default('staging'),
});

export const CreateScopeSchema = z.object({
  environment: ScopeEnvironmentSchema,
  packageIdentifier: z.string().min(3).max(160),
  allowedDomains: z.array(z.string().min(3).max(200)).max(20).default([]),
  allowPrivateStaticAudit: z.boolean().default(true),
  ownerAttestation: z.string().min(10).max(500),
  expiresAt: z.string().datetime(),
});

export const CreateUploadSessionSchema = z.object({
  fileName: z.string().min(3).max(200),
  contentType: z.string().default('application/vnd.android.package-archive'),
  expectedSizeBytes: z.number().int().positive().max(104_857_600),
});

export const CreateReleaseSchema = z.object({
  artifactId: z.string().uuid(),
  versionName: z.string().min(1).max(64).optional(),
  buildNumber: z.string().min(1).max(64).optional(),
  environment: ScopeEnvironmentSchema.default('staging'),
  gitCommitSha: z.string().max(64).optional(),
  notes: z.string().max(1000).optional(),
});

export const CreateRunSchema = z.object({
  scopeId: z.string().uuid(),
  modules: z.array(z.enum(['android_static_audit'])).min(1).default(['android_static_audit']),
  disabledRuleIds: z.array(z.string()).max(20).optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export const RunStateSchema = z.enum([
  'CREATED',
  'UPLOAD_VALIDATING',
  'QUEUED',
  'RUNNING',
  'REPORTING',
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
  'REJECTED',
]);
export type RunState = z.infer<typeof RunStateSchema>;

export const SeveritySchema = z.enum(['critical', 'high', 'medium', 'low', 'info']);
export type Severity = z.infer<typeof SeveritySchema>;

export const ConfidenceSchema = z.enum(['confirmed', 'likely', 'possible']);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const FindingStatusSchema = z.enum([
  'open',
  'triaged',
  'assigned',
  'resolved_verified',
  'reopened',
  'accepted_risk',
  'false_positive',
  'not_retested',
]);
export type FindingStatus = z.infer<typeof FindingStatusSchema>;

export const CoverageStatusSchema = z.enum([
  'EXECUTED_PASS',
  'EXECUTED_FAIL',
  'SKIPPED',
  'UNSUPPORTED',
  'ERROR',
  'NOT_REQUESTED',
]);
export type CoverageStatus = z.infer<typeof CoverageStatusSchema>;

export const GateDecisionSchema = z.enum([
  'BLOCK',
  'REVIEW',
  'PASS_WITHIN_TESTED_SCOPE',
  'INCOMPLETE',
]);
export type GateDecision = z.infer<typeof GateDecisionSchema>;

export const DiffClassificationSchema = z.enum([
  'NEW',
  'EXISTING',
  'RESOLVED_VERIFIED',
  'REOPENED',
  'NOT_RETESTED',
]);
export type DiffClassification = z.infer<typeof DiffClassificationSchema>;

export const WorkerFindingSchema = z.object({
  ruleId: z.string(),
  ruleVersion: z.string(),
  category: z.string(),
  standardControlRefs: z.array(z.string()),
  severity: SeveritySchema,
  confidence: ConfidenceSchema,
  title: z.string(),
  summary: z.string(),
  affectedComponent: z.string(),
  sourceLocation: z.string().nullable(),
  expectedBehavior: z.string(),
  observedBehavior: z.string(),
  evidenceRedacted: z.string(),
  remediation: z.string(),
  impactRationale: z.string(),
  fingerprint: z.string(),
});
export type WorkerFinding = z.infer<typeof WorkerFindingSchema>;

export const WorkerCoverageRecordSchema = z.object({
  ruleId: z.string(),
  ruleVersion: z.string(),
  status: CoverageStatusSchema,
  reason: z.string().nullable(),
});
export type WorkerCoverageRecord = z.infer<typeof WorkerCoverageRecordSchema>;

export const WorkerApkMetadataSchema = z.object({
  sha256: z.string(),
  fileSizeBytes: z.number().int().nonnegative(),
  entryCount: z.number().int().nonnegative(),
  uncompressedTotalBytes: z.number().int().nonnegative(),
  packageName: z.string().nullable(),
  versionName: z.string().nullable(),
  versionCode: z.string().nullable(),
  minSdkVersion: z.number().int().nullable(),
  targetSdkVersion: z.number().int().nullable(),
  debuggable: z.boolean().nullable(),
  allowBackup: z.boolean().nullable(),
  usesCleartextTraffic: z.boolean().nullable(),
  permissions: z.array(z.string()),
  exportedComponents: z.array(z.string()),
  signatureEntries: z.array(z.string()),
  detectedFacts: z.array(z.string()),
  frameworkClues: z.array(z.string()),
  dependencies: z.array(
    z.object({
      name: z.string(),
      version: z.string(),
      sourceEntry: z.string(),
    }),
  ),
});
export type WorkerApkMetadata = z.infer<typeof WorkerApkMetadataSchema>;

export const WorkerScanResultSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  scannerName: z.string(),
  scannerVersion: z.string(),
  rulesetVersion: z.string(),
  rulesetDigestSha256: z.string(),
  status: z.enum(['COMPLETED', 'PARTIAL', 'REJECTED', 'FAILED']),
  rejectionReason: z.string().nullable(),
  durationMs: z.number().int().nonnegative(),
  metadata: WorkerApkMetadataSchema.nullable(),
  findings: z.array(WorkerFindingSchema),
  coverage: z.array(WorkerCoverageRecordSchema),
  limitations: z.array(z.string()),
});
export type WorkerScanResult = z.infer<typeof WorkerScanResultSchema>;

export const GateOverrideSchema = z.object({
  decision: z.enum(['PASS_WITHIN_TESTED_SCOPE', 'REVIEW']),
  reason: z.string().min(12).max(1000),
  expiresAt: z.string().datetime(),
});

export const UpdateFindingStatusSchema = z.object({
  status: FindingStatusSchema,
  reason: z.string().min(5).max(500).optional(),
  expiresAt: z.string().datetime().optional(),
});

// ---- Support & Admin ----

export const CreateSupportTicketSchema = z.object({
  category: z.enum(['billing', 'sdk_integration', 'runner', 'scan_result', 'security_privacy', 'general']),
  subject: z.string().min(4).max(160),
  description: z.string().min(10).max(4000),
  projectId: z.string().uuid().optional(),
  runId: z.string().uuid().optional(),
  attachSanitizedDiagnostics: z.boolean().default(false),
});

export const UpdateFeatureFlagSchema = z.object({
  enabled: z.boolean(),
  rolloutScope: z.enum(['global', 'allowlist', 'disabled']).optional(),
  allowedOrgIds: z.array(z.string().uuid()).optional(),
  reason: z.string().min(6).max(300),
});

export const SignupSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(10).max(128),
  fullName: z.string().min(2).max(120),
  organizationName: z.string().min(2).max(120),
});

export const LoginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(128),
  totpCode: z.string().regex(/^\d{6}$/).optional(),
});
