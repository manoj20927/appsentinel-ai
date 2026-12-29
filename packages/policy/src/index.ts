import type {
  AuthorizationDenial,
  Confidence,
  CoverageStatus,
  DiffClassification,
  FindingStatus,
  GateDecision,
  PlanFeatures,
  RunState,
  Severity,
  SubscriptionState,
} from '@appsentinel/contracts';

export interface PolicyFindingInput {
  id: string;
  ruleId: string;
  ruleVersion: string;
  severity: Severity;
  confidence: Confidence;
  status: FindingStatus;
  title: string;
  fingerprint: string;
  affectedComponent: string;
}

export interface PolicyCoverageInput {
  ruleId: string;
  ruleVersion: string;
  status: CoverageStatus;
  reason: string | null;
}

export interface GateOverrideInput {
  decision: 'PASS_WITHIN_TESTED_SCOPE' | 'REVIEW';
  reason: string;
  approvedByEmail: string;
  approvedAt: string;
  expiresAt: string;
}

export interface ReleaseGateEvaluation {
  computedDecision: GateDecision;
  effectiveDecision: GateDecision;
  overrideActive: boolean;
  override: GateOverrideInput | null;
  reasons: string[];
  missingRequiredRuleIds: string[];
  blockerFindingIds: string[];
  reviewFindingIds: string[];
  coverageSummary: {
    executedPass: number;
    executedFail: number;
    skipped: number;
    unsupported: number;
    error: number;
    notRequested: number;
    total: number;
  };
  disclaimer: string;
}

const OPEN_FINDING_STATUSES = new Set<FindingStatus>([
  'open',
  'triaged',
  'assigned',
  'reopened',
  'not_retested',
]);

export function evaluateReleaseGate(params: {
  runStatus: RunState;
  findings: PolicyFindingInput[];
  coverage: PolicyCoverageInput[];
  requiredRuleIds: string[];
  override?: GateOverrideInput | null;
  now?: Date;
}): ReleaseGateEvaluation {
  const now = params.now ?? new Date();
  const coverageMap = new Map<string, PolicyCoverageInput>();
  const summary = {
    executedPass: 0,
    executedFail: 0,
    skipped: 0,
    unsupported: 0,
    error: 0,
    notRequested: 0,
    total: params.coverage.length,
  };

  for (const rec of params.coverage) {
    coverageMap.set(rec.ruleId, rec);
    if (rec.status === 'EXECUTED_PASS') summary.executedPass += 1;
    else if (rec.status === 'EXECUTED_FAIL') summary.executedFail += 1;
    else if (rec.status === 'SKIPPED') summary.skipped += 1;
    else if (rec.status === 'UNSUPPORTED') summary.unsupported += 1;
    else if (rec.status === 'ERROR') summary.error += 1;
    else if (rec.status === 'NOT_REQUESTED') summary.notRequested += 1;
  }

  const missingRequiredRuleIds: string[] = [];
  for (const ruleId of params.requiredRuleIds) {
    const rec = coverageMap.get(ruleId);
    if (!rec || (rec.status !== 'EXECUTED_PASS' && rec.status !== 'EXECUTED_FAIL')) {
      missingRequiredRuleIds.push(ruleId);
    }
  }

  const openFindings = params.findings.filter((f) => OPEN_FINDING_STATUSES.has(f.status));
  const blockerFindingIds: string[] = [];
  const reviewFindingIds: string[] = [];

  for (const f of openFindings) {
    if ((f.severity === 'critical' || f.severity === 'high') && f.confidence === 'confirmed') {
      blockerFindingIds.push(f.id);
    } else if (
      f.severity === 'critical' ||
      f.severity === 'high' ||
      (f.severity === 'medium' && f.confidence === 'confirmed')
    ) {
      reviewFindingIds.push(f.id);
    }
  }

  const reasons: string[] = [];
  let computedDecision: GateDecision;

  if (
    params.runStatus === 'FAILED' ||
    params.runStatus === 'CANCELLED' ||
    params.runStatus === 'REJECTED' ||
    params.runStatus === 'CREATED' ||
    params.runStatus === 'QUEUED' ||
    params.runStatus === 'RUNNING' ||
    params.runStatus === 'UPLOAD_VALIDATING' ||
    params.runStatus === 'REPORTING'
  ) {
    computedDecision = 'INCOMPLETE';
    reasons.push(`Scan run is in state ${params.runStatus}; required static checks did not finish.`);
  } else if (missingRequiredRuleIds.length > 0) {
    computedDecision = 'INCOMPLETE';
    reasons.push(
      `Required checks lacked executed coverage: ${missingRequiredRuleIds.join(', ')}. A release gate cannot pass without required coverage.`,
    );
  } else if (blockerFindingIds.length > 0) {
    computedDecision = 'BLOCK';
    reasons.push(
      `${blockerFindingIds.length} confirmed high/critical finding(s) violate release policy.`,
    );
  } else if (reviewFindingIds.length > 0) {
    computedDecision = 'REVIEW';
    reasons.push(
      `${reviewFindingIds.length} candidate high/critical or confirmed medium finding(s) require reviewer triage.`,
    );
  } else {
    computedDecision = 'PASS_WITHIN_TESTED_SCOPE';
    reasons.push(
      `All ${params.requiredRuleIds.length} required static checks executed with no open policy blockers.`,
    );
  }

  let effectiveDecision = computedDecision;
  let overrideActive = false;
  if (params.override) {
    const expires = new Date(params.override.expiresAt);
    if (!Number.isNaN(expires.getTime()) && expires > now) {
      effectiveDecision = params.override.decision;
      overrideActive = true;
      reasons.push(
        `Authorized override applied by ${params.override.approvedByEmail} until ${params.override.expiresAt}: ${params.override.reason}`,
      );
    }
  }

  return {
    computedDecision,
    effectiveDecision,
    overrideActive,
    override: overrideActive ? params.override ?? null : null,
    reasons,
    missingRequiredRuleIds,
    blockerFindingIds,
    reviewFindingIds,
    coverageSummary: summary,
    disclaimer:
      'Decision reflects only the executed static rules within the authorized scope; this is not a security certification or guarantee of 100% security.',
  };
}

export interface ComparisonItem {
  fingerprint: string;
  ruleId: string;
  ruleVersion: string;
  title: string;
  severity: Severity;
  confidence: Confidence;
  affectedComponent: string;
  classification: DiffClassification;
  rationale: string;
  baseFindingId: string | null;
  candidateFindingId: string | null;
}

export interface CoverageChange {
  ruleId: string;
  baseStatus: CoverageStatus | 'MISSING';
  baseRuleVersion: string | null;
  candidateStatus: CoverageStatus | 'MISSING';
  candidateRuleVersion: string | null;
  comparable: boolean;
  note: string;
}

export interface ReleaseComparisonResult {
  comparableScope: boolean;
  comparabilityWarnings: string[];
  counts: {
    new: number;
    existing: number;
    resolvedVerified: number;
    reopened: number;
    notRetested: number;
  };
  items: ComparisonItem[];
  coverageChanges: CoverageChange[];
}

export function compareReleases(params: {
  baseFindings: PolicyFindingInput[];
  baseCoverage: PolicyCoverageInput[];
  candidateFindings: PolicyFindingInput[];
  candidateCoverage: PolicyCoverageInput[];
  previouslyResolvedFingerprints?: Set<string>;
}): ReleaseComparisonResult {
  const baseCovMap = new Map(params.baseCoverage.map((c) => [c.ruleId, c]));
  const candCovMap = new Map(params.candidateCoverage.map((c) => [c.ruleId, c]));
  const baseByFp = new Map(params.baseFindings.map((f) => [f.fingerprint, f]));
  const candByFp = new Map(params.candidateFindings.map((f) => [f.fingerprint, f]));

  const allRuleIds = Array.from(new Set([...baseCovMap.keys(), ...candCovMap.keys()])).sort();
  const coverageChanges: CoverageChange[] = [];
  const comparabilityWarnings: string[] = [];

  for (const ruleId of allRuleIds) {
    const b = baseCovMap.get(ruleId);
    const c = candCovMap.get(ruleId);
    const bExec = b && (b.status === 'EXECUTED_PASS' || b.status === 'EXECUTED_FAIL');
    const cExec = c && (c.status === 'EXECUTED_PASS' || c.status === 'EXECUTED_FAIL');
    const sameVersion = Boolean(b && c && b.ruleVersion === c.ruleVersion);
    const comparable = Boolean(bExec && cExec && sameVersion);
    let note = 'Matched executed rule and version.';
    if (!bExec || !cExec) {
      note = `Coverage mismatch: base=${b?.status ?? 'MISSING'}, candidate=${c?.status ?? 'MISSING'}.`;
      comparabilityWarnings.push(`Rule ${ruleId}: ${note}`);
    } else if (!sameVersion) {
      note = `Rule version changed from ${b?.ruleVersion} to ${c?.ruleVersion}; direct resolution requires matching retest.`;
      comparabilityWarnings.push(`Rule ${ruleId}: ${note}`);
    }
    coverageChanges.push({
      ruleId,
      baseStatus: b?.status ?? 'MISSING',
      baseRuleVersion: b?.ruleVersion ?? null,
      candidateStatus: c?.status ?? 'MISSING',
      candidateRuleVersion: c?.ruleVersion ?? null,
      comparable,
      note,
    });
  }

  const items: ComparisonItem[] = [];
  const counts = {
    new: 0,
    existing: 0,
    resolvedVerified: 0,
    reopened: 0,
    notRetested: 0,
  };

  for (const baseFinding of params.baseFindings) {
    const candFinding = candByFp.get(baseFinding.fingerprint);
    if (candFinding) {
      counts.existing += 1;
      items.push({
        fingerprint: baseFinding.fingerprint,
        ruleId: candFinding.ruleId,
        ruleVersion: candFinding.ruleVersion,
        title: candFinding.title,
        severity: candFinding.severity,
        confidence: candFinding.confidence,
        affectedComponent: candFinding.affectedComponent,
        classification: 'EXISTING',
        rationale: 'Finding persists in candidate release under the same fingerprint.',
        baseFindingId: baseFinding.id,
        candidateFindingId: candFinding.id,
      });
    } else {
      const candCov = candCovMap.get(baseFinding.ruleId);
      const executedInCandidate =
        candCov && (candCov.status === 'EXECUTED_PASS' || candCov.status === 'EXECUTED_FAIL');
      const sameRuleVersion = candCov && candCov.ruleVersion === baseFinding.ruleVersion;

      if (executedInCandidate && sameRuleVersion) {
        counts.resolvedVerified += 1;
        items.push({
          fingerprint: baseFinding.fingerprint,
          ruleId: baseFinding.ruleId,
          ruleVersion: baseFinding.ruleVersion,
          title: baseFinding.title,
          severity: baseFinding.severity,
          confidence: baseFinding.confidence,
          affectedComponent: baseFinding.affectedComponent,
          classification: 'RESOLVED_VERIFIED',
          rationale: `Matching rule ${baseFinding.ruleId} v${baseFinding.ruleVersion} executed in candidate (${candCov.status}) and finding no longer reproduces.`,
          baseFindingId: baseFinding.id,
          candidateFindingId: null,
        });
      } else {
        counts.notRetested += 1;
        const why = !candCov
          ? 'Rule was absent from candidate coverage.'
          : !executedInCandidate
            ? `Rule status in candidate was ${candCov.status} (${candCov.reason ?? 'not executed'}).`
            : `Rule version changed (${baseFinding.ruleVersion} -> ${candCov.ruleVersion}).`;
        items.push({
          fingerprint: baseFinding.fingerprint,
          ruleId: baseFinding.ruleId,
          ruleVersion: baseFinding.ruleVersion,
          title: baseFinding.title,
          severity: baseFinding.severity,
          confidence: baseFinding.confidence,
          affectedComponent: baseFinding.affectedComponent,
          classification: 'NOT_RETESTED',
          rationale: `Cannot count as resolved: ${why}`,
          baseFindingId: baseFinding.id,
          candidateFindingId: null,
        });
      }
    }
  }

  for (const candFinding of params.candidateFindings) {
    if (!baseByFp.has(candFinding.fingerprint)) {
      const isReopened = params.previouslyResolvedFingerprints?.has(candFinding.fingerprint) ?? false;
      if (isReopened) {
        counts.reopened += 1;
      } else {
        counts.new += 1;
      }
      items.push({
        fingerprint: candFinding.fingerprint,
        ruleId: candFinding.ruleId,
        ruleVersion: candFinding.ruleVersion,
        title: candFinding.title,
        severity: candFinding.severity,
        confidence: candFinding.confidence,
        affectedComponent: candFinding.affectedComponent,
        classification: isReopened ? 'REOPENED' : 'NEW',
        rationale: isReopened
          ? 'Fingerprint previously resolved in an earlier release has reappeared.'
          : 'New finding observed in candidate release.',
        baseFindingId: null,
        candidateFindingId: candFinding.id,
      });
    }
  }

  return {
    comparableScope: comparabilityWarnings.length === 0,
    comparabilityWarnings,
    counts,
    items,
    coverageChanges,
  };
}

export function evaluateSubscriptionEntitlement(params: {
  subscriptionState: SubscriptionState;
  features: PlanFeatures;
  requiredFeature: keyof PlanFeatures;
}): AuthorizationDenial | null {
  const activeStates = new Set<SubscriptionState>([
    'FREE',
    'TRIALING',
    'ACTIVE',
    'CANCEL_AT_PERIOD_END',
    'PAST_DUE',
  ]);
  if (!activeStates.has(params.subscriptionState)) {
    return {
      dimension: 'entitlement',
      code: `SUBSCRIPTION_${params.subscriptionState}`,
      message: `Organization subscription state (${params.subscriptionState}) does not allow starting new resource-consuming runs.`,
      recommendedAction: 'Review billing status or update payment method to restore active entitlements.',
    };
  }
  if (!params.features[params.requiredFeature]) {
    return {
      dimension: 'entitlement',
      code: 'FEATURE_NOT_IN_PLAN',
      message: `The active plan does not include ${params.requiredFeature}.`,
      recommendedAction: 'Upgrade to an eligible plan or select only modules included in your current plan.',
    };
  }
  return null;
}
