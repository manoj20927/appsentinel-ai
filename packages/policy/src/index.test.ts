import test from 'node:test';
import assert from 'node:assert/strict';
import { compareReleases, evaluateReleaseGate, evaluateSubscriptionEntitlement } from './index.js';

test('release gate returns INCOMPLETE when required rule was skipped or missing', () => {
  const gate = evaluateReleaseGate({
    runStatus: 'COMPLETED',
    findings: [],
    coverage: [
      { ruleId: 'AND-CFG-001', ruleVersion: '1.0.0', status: 'EXECUTED_PASS', reason: null },
      { ruleId: 'AND-NET-001', ruleVersion: '1.0.0', status: 'SKIPPED', reason: 'Disabled by request' },
    ],
    requiredRuleIds: ['AND-CFG-001', 'AND-NET-001'],
  });
  assert.equal(gate.computedDecision, 'INCOMPLETE');
  assert.deepEqual(gate.missingRequiredRuleIds, ['AND-NET-001']);
});

test('release gate returns BLOCK on confirmed high finding and honors active override', () => {
  const gate = evaluateReleaseGate({
    runStatus: 'COMPLETED',
    findings: [
      {
        id: 'f-1',
        ruleId: 'AND-CFG-001',
        ruleVersion: '1.0.0',
        severity: 'high',
        confidence: 'confirmed',
        status: 'open',
        title: 'Debuggable enabled',
        fingerprint: 'fp-1',
        affectedComponent: 'AndroidManifest.xml',
      },
    ],
    coverage: [
      { ruleId: 'AND-CFG-001', ruleVersion: '1.0.0', status: 'EXECUTED_FAIL', reason: null },
    ],
    requiredRuleIds: ['AND-CFG-001'],
    override: {
      decision: 'REVIEW',
      reason: 'Staging QA build approved for internal review only',
      approvedByEmail: 'release@example.test',
      approvedAt: '2026-12-29T00:00:00.000Z',
      expiresAt: '2027-01-10T00:00:00.000Z',
    },
    now: new Date('2026-12-29T12:00:00.000Z'),
  });
  assert.equal(gate.computedDecision, 'BLOCK');
  assert.equal(gate.effectiveDecision, 'REVIEW');
  assert.equal(gate.overrideActive, true);
});

test('release comparison distinguishes RESOLVED_VERIFIED from NOT_RETESTED when coverage is missing', () => {
  const diff = compareReleases({
    baseFindings: [
      {
        id: 'b1',
        ruleId: 'AND-CFG-001',
        ruleVersion: '1.0.0',
        severity: 'high',
        confidence: 'confirmed',
        status: 'open',
        title: 'Debuggable',
        fingerprint: 'fp-debug',
        affectedComponent: 'AndroidManifest.xml',
      },
      {
        id: 'b2',
        ruleId: 'AND-NET-001',
        ruleVersion: '1.0.0',
        severity: 'high',
        confidence: 'confirmed',
        status: 'open',
        title: 'Cleartext',
        fingerprint: 'fp-clear',
        affectedComponent: 'AndroidManifest.xml',
      },
      {
        id: 'b3',
        ruleId: 'AND-STO-001',
        ruleVersion: '1.0.0',
        severity: 'medium',
        confidence: 'confirmed',
        status: 'open',
        title: 'Backup',
        fingerprint: 'fp-backup',
        affectedComponent: 'AndroidManifest.xml',
      },
    ],
    baseCoverage: [
      { ruleId: 'AND-CFG-001', ruleVersion: '1.0.0', status: 'EXECUTED_FAIL', reason: null },
      { ruleId: 'AND-NET-001', ruleVersion: '1.0.0', status: 'EXECUTED_FAIL', reason: null },
      { ruleId: 'AND-STO-001', ruleVersion: '1.0.0', status: 'EXECUTED_FAIL', reason: null },
    ],
    candidateFindings: [
      {
        id: 'c3',
        ruleId: 'AND-STO-001',
        ruleVersion: '1.0.0',
        severity: 'medium',
        confidence: 'confirmed',
        status: 'open',
        title: 'Backup',
        fingerprint: 'fp-backup',
        affectedComponent: 'AndroidManifest.xml',
      },
    ],
    candidateCoverage: [
      { ruleId: 'AND-CFG-001', ruleVersion: '1.0.0', status: 'EXECUTED_PASS', reason: null },
      { ruleId: 'AND-NET-001', ruleVersion: '1.0.0', status: 'SKIPPED', reason: 'Skipped by user' },
      { ruleId: 'AND-STO-001', ruleVersion: '1.0.0', status: 'EXECUTED_FAIL', reason: null },
    ],
  });

  assert.equal(diff.counts.resolvedVerified, 1);
  assert.equal(diff.counts.notRetested, 1);
  assert.equal(diff.counts.existing, 1);
  assert.equal(diff.comparableScope, false);
});

test('entitlement policy rejects GRACE_RESTRICTED and missing features', () => {
  const denial = evaluateSubscriptionEntitlement({
    subscriptionState: 'GRACE_RESTRICTED',
    features: {
      androidStaticAudit: true,
      releaseComparison: true,
      ciGate: false,
      reportExportHtml: true,
      reportExportJson: true,
      runtimeDeviceLab: false,
      flutterSdkIngest: false,
      privateRunner: false,
    },
    requiredFeature: 'androidStaticAudit',
  });
  assert.equal(denial?.code, 'SUBSCRIPTION_GRACE_RESTRICTED');
});
