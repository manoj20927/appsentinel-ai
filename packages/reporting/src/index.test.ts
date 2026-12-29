import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRedactedHtmlReport, buildRedactedJsonReport } from './index.js';

test('report builders escape HTML and redact sensitive tokens', () => {
  const sample = {
    generatedAt: '2026-12-29T12:00:00.000Z',
    organizationName: 'Acme <Agency>',
    projectName: 'FieldWork Pilot',
    packageIdentifier: 'com.acme.fieldwork.pilot',
    releaseId: 'rel-1',
    versionName: '1.0.0',
    buildNumber: '100',
    artifactSha256: 'a'.repeat(64),
    environment: 'staging',
    scopeSummary: {
      scopeId: 'scope-1',
      environment: 'staging',
      ownerAttestation: 'Owned synthetic app',
      expiresAt: '2027-01-30T00:00:00.000Z',
    },
    runSummary: {
      runId: 'run-1',
      status: 'COMPLETED',
      scannerName: 'appsentinel-android-static',
      scannerVersion: '1.0.0',
      rulesetVersion: '1.0.0',
      rulesetDigestSha256: 'b'.repeat(64),
      startedAt: '2026-12-29T11:59:00.000Z',
      completedAt: '2026-12-29T11:59:02.000Z',
    },
    gate: {
      computedDecision: 'BLOCK' as const,
      effectiveDecision: 'BLOCK' as const,
      overrideActive: false,
      override: null,
      reasons: ['Confirmed high finding'],
      missingRequiredRuleIds: [],
      blockerFindingIds: ['f1'],
      reviewFindingIds: [],
      coverageSummary: {
        executedPass: 9,
        executedFail: 1,
        skipped: 0,
        unsupported: 0,
        error: 0,
        notRequested: 0,
        total: 10,
      },
      disclaimer: 'Not 100% secure.',
    },
    findings: [
      {
        id: 'f1',
        ruleId: 'AND-SEC-001',
        ruleVersion: '1.0.0',
        category: 'secrets_hygiene',
        standardControlRefs: ['MASVS-STORAGE-1'],
        severity: 'critical',
        confidence: 'likely',
        status: 'open',
        title: 'Secret candidate',
        summary: 'Found SYNTH_TEST_KEY_99887766554433221100 in <script>alert(1)</script>',
        affectedComponent: 'classes.dex',
        evidenceRedacted: 'SYNTH_TEST_KEY_99887766554433221100',
        remediation: 'Remove secret',
      },
    ],
    coverage: [{ ruleId: 'AND-SEC-001', ruleVersion: '1.0.0', status: 'EXECUTED_FAIL', reason: null }],
    limitations: ['Static APK checks only'],
  };

  const json = JSON.stringify(buildRedactedJsonReport(sample));
  const html = buildRedactedHtmlReport(sample);
  assert.equal(json.includes('SYNTH_TEST_KEY_99887766554433221100'), false);
  assert.equal(html.includes('SYNTH_TEST_KEY_99887766554433221100'), false);
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('&lt;script&gt;'), true);
});
