import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { createConfiguredApp } from '../main.js';
import { BillingService } from '../billing/billing.service.js';
import { AuthService } from '../auth/auth.service.js';
import { generateTotpCode } from '../common/crypto.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const FIXTURES = join(REPO_ROOT, 'packages', 'test-fixtures', 'generated');

interface ApiCtx {
  app: INestApplication;
  baseUrl: string;
  tmpDir: string;
}

async function startTestApp(): Promise<ApiCtx> {
  process.env.NODE_ENV = 'test';
  process.env.BILLING_MODE = 'sandbox';
  process.env.BILLING_WEBHOOK_SECRET_SANDBOX = 'whsec_test_integration_secret_123456';
  const tmpDir = mkdtempSync(join(tmpdir(), 'appsentinel-test-'));
  const app = await createConfiguredApp({
    databaseUrl: 'pglite://:memory:',
    storageRoot: join(tmpDir, 'storage'),
  });
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address() as { port: number };
  return { app, baseUrl: `http://127.0.0.1:${addr.port}`, tmpDir };
}

async function reqJson(
  baseUrl: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body:
      opts.body === undefined
        ? undefined
        : typeof opts.body === 'string'
          ? opts.body
          : Buffer.isBuffer(opts.body)
            ? new Uint8Array(opts.body)
            : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, text };
}

async function waitForRunTerminal(baseUrl: string, token: string, runId: string) {
  const terminal = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'REJECTED', 'CANCELLED']);
  for (let i = 0; i < 80; i += 1) {
    const r = await reqJson(baseUrl, `/v1/runs/${runId}`, { token });
    if (r.status === 200 && terminal.has(r.json.status)) return r.json;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Run ${runId} did not finish in time`);
}

async function uploadFixture(
  baseUrl: string,
  token: string,
  projectId: string,
  fileName: string,
) {
  const bytes = readFileSync(join(FIXTURES, fileName));
  const sess = await reqJson(baseUrl, `/v1/projects/${projectId}/artifacts/upload-session`, {
    method: 'POST',
    token,
    body: {
      fileName,
      contentType: 'application/vnd.android.package-archive',
      expectedSizeBytes: bytes.length,
    },
  });
  assert.equal(sess.status, 201);
  const up = await reqJson(baseUrl, `/v1/artifacts/${sess.json.artifactId}/upload`, {
    method: 'PUT',
    token,
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  assert.equal(up.status, 200);
  const comp = await reqJson(baseUrl, `/v1/artifacts/${sess.json.artifactId}/complete`, {
    method: 'POST',
    token,
  });
  return { artifactId: sess.json.artifactId as string, completeRes: comp };
}

test('AppSentinel AI P0-A + P0-B end-to-end security, billing, scanning, comparison, isolation & admin verification', async () => {
  const ctx = await startTestApp();
  try {
    const billingService = ctx.app.get(BillingService);
    const authService = ctx.app.get(AuthService);

    // 1. Health & Public Plan Catalog
    const health = await reqJson(ctx.baseUrl, '/v1/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.billingMode, 'sandbox');

    const plans = await reqJson(ctx.baseUrl, '/v1/plans');
    assert.equal(plans.status, 200);
    assert.equal(plans.json.plans.length, 4);

    // 2. Tenant A & Tenant B Signup
    const tenantA = await reqJson(ctx.baseUrl, '/v1/auth/signup', {
      method: 'POST',
      body: {
        email: 'owner-a@agency-a.test',
        password: 'StrongPasswordA!2026',
        fullName: 'Owner A',
        organizationName: 'Agency A',
      },
    });
    assert.equal(tenantA.status, 201);
    const tokenA = tenantA.json.accessToken as string;
    const orgA = tenantA.json.organization.id as string;

    const tenantB = await reqJson(ctx.baseUrl, '/v1/auth/signup', {
      method: 'POST',
      body: {
        email: 'owner-b@agency-b.test',
        password: 'StrongPasswordB!2026',
        fullName: 'Owner B',
        organizationName: 'Agency B',
      },
    });
    assert.equal(tenantB.status, 201);
    const tokenB = tenantB.json.accessToken as string;
    const orgB = tenantB.json.organization.id as string;

    // Add a Developer member to Org A (must NOT be allowed to change billing!)
    const addDev = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/members`, {
      method: 'POST',
      token: tokenA,
      body: {
        email: 'dev-a@agency-a.test',
        fullName: 'Dev A',
        password: 'StrongDevPassword!2026',
        role: 'developer',
      },
    });
    assert.equal(addDev.status, 201);
    const devLogin = await reqJson(ctx.baseUrl, '/v1/auth/login', {
      method: 'POST',
      body: { email: 'dev-a@agency-a.test', password: 'StrongDevPassword!2026' },
    });
    assert.equal(devLogin.status, 200);
    const devTokenA = devLogin.json.accessToken as string;

    // 3. Billing RBAC: Developer cannot start checkout or edit spending policy
    const devCheckout = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/billing/checkout-session`, {
      method: 'POST',
      token: devTokenA,
      body: { priceVersionId: 'price_dev_inr_mo_v1', acceptedTerms: true },
    });
    assert.equal(devCheckout.status, 403);

    const devPolicy = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/spending-policy`, {
      method: 'PUT',
      token: devTokenA,
      body: { hardCapEnabled: false, allowPaidOverage: false, overageCapMinor: 0, currency: 'INR' },
    });
    assert.equal(devPolicy.status, 403);

    // 4. Concurrent Quota Reservation Race Test on Free plan (cap = 2 static_scans)
    const raceResults = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        billingService
          .reserveStaticScanUsage({
            organizationId: orgB,
            artifactSizeBytes: 50_000,
            idempotencyKey: `race_key_${n}`,
            resourceRef: `run_race_${n}`,
          })
          .then(() => 'RESERVED')
          .catch((err) => err?.response?.code ?? 'DENIED'),
      ),
    );
    assert.equal(raceResults.filter((r) => r === 'RESERVED').length, 2);
    assert.equal(raceResults.filter((r) => r === 'QUOTA_EXCEEDED_STATIC_SCANS').length, 3);

    // Idempotent retry of existing key succeeds without double-consuming; releasing frees quota
    const retryRes = await billingService.reserveStaticScanUsage({
      organizationId: orgB,
      artifactSizeBytes: 50_000,
      idempotencyKey: 'race_key_1',
      resourceRef: 'run_race_1',
    });
    assert.equal(retryRes.alreadyReserved, true);
    await billingService.releaseStaticScanUsage(orgB, 'race_key_1');
    await billingService.releaseStaticScanUsage(orgB, 'race_key_2');

    // 5. Checkout Session + Forged Webhook + Replay + Out-Of-Order Webhook Verification
    const checkout = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/billing/checkout-session`, {
      method: 'POST',
      token: tokenA,
      body: { priceVersionId: 'price_dev_inr_mo_v1', acceptedTerms: true },
    });
    assert.equal(checkout.status, 201);
    assert.equal(checkout.json.status, 'CHECKOUT_PENDING');

    // Verify checkout alone did NOT activate paid plan
    const beforeWh = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/billing/status`, { token: tokenA });
    assert.equal(beforeWh.json.subscription.planTier, 'free');

    // Forged signature MUST be rejected (403)
    const nowIso = new Date().toISOString();
    const validPayload = JSON.stringify({
      eventId: 'evt_verified_1001',
      eventType: 'checkout.completed',
      eventOccurredAt: nowIso,
      organizationId: orgA,
      providerCustomerRef: `cus_sandbox_${orgA.replace(/-/g, '').slice(0, 16)}`,
      providerSubscriptionRef: `sub_sandbox_${orgA.replace(/-/g, '').slice(0, 16)}`,
      providerSessionRef: checkout.json.providerSessionRef,
      priceVersionId: 'price_dev_inr_mo_v1',
      invoiceRef: 'inv_verified_1001',
    });
    const forgedRes = await reqJson(ctx.baseUrl, '/v1/billing/webhooks/sandbox_fake', {
      method: 'POST',
      headers: { 'X-AppSentinel-Billing-Signature': '0'.repeat(64) },
      body: validPayload,
    });
    assert.equal(forgedRes.status, 403);

    // Wrong customer reference crossover MUST be rejected (403)
    const wrongCustPayload = JSON.stringify({
      eventId: 'evt_wrong_cust_1',
      eventType: 'checkout.completed',
      eventOccurredAt: nowIso,
      organizationId: orgA,
      providerCustomerRef: 'cus_sandbox_other_tenant',
      providerSubscriptionRef: 'sub_other',
    });
    const wrongCustSig = billingService.sandboxAdapter.signTestWebhookPayload(wrongCustPayload);
    const wrongCustRes = await reqJson(ctx.baseUrl, '/v1/billing/webhooks/sandbox_fake', {
      method: 'POST',
      headers: { 'X-AppSentinel-Billing-Signature': wrongCustSig },
      body: wrongCustPayload,
    });
    assert.equal(wrongCustRes.status, 403);

    // Valid signed webhook activates Developer plan
    const validSig = billingService.sandboxAdapter.signTestWebhookPayload(validPayload);
    const whOk = await reqJson(ctx.baseUrl, '/v1/billing/webhooks/sandbox_fake', {
      method: 'POST',
      headers: { 'X-AppSentinel-Billing-Signature': validSig },
      body: validPayload,
    });
    assert.equal(whOk.status, 200);
    assert.equal(whOk.json.state, 'ACTIVE');
    assert.equal(whOk.json.duplicate, false);

    // Duplicate replay returns duplicate=true idempotently
    const whDup = await reqJson(ctx.baseUrl, '/v1/billing/webhooks/sandbox_fake', {
      method: 'POST',
      headers: { 'X-AppSentinel-Billing-Signature': validSig },
      body: validPayload,
    });
    assert.equal(whDup.status, 200);
    assert.equal(whDup.json.duplicate, true);

    // Out-of-order older failure event must NOT revert ACTIVE state
    const olderPayload = JSON.stringify({
      eventId: 'evt_older_failure_999',
      eventType: 'invoice.payment_failed',
      eventOccurredAt: new Date(Date.now() - 60_000).toISOString(),
      organizationId: orgA,
      providerCustomerRef: `cus_sandbox_${orgA.replace(/-/g, '').slice(0, 16)}`,
      providerSubscriptionRef: `sub_sandbox_${orgA.replace(/-/g, '').slice(0, 16)}`,
    });
    const olderSig = billingService.sandboxAdapter.signTestWebhookPayload(olderPayload);
    const olderRes = await reqJson(ctx.baseUrl, '/v1/billing/webhooks/sandbox_fake', {
      method: 'POST',
      headers: { 'X-AppSentinel-Billing-Signature': olderSig },
      body: olderPayload,
    });
    assert.equal(olderRes.status, 200);
    assert.equal(olderRes.json.ignoredOutOfOrder, true);
    assert.equal(olderRes.json.state, 'ACTIVE');

    const afterWh = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/billing/status`, { token: tokenA });
    assert.equal(afterWh.json.subscription.planTier, 'developer');
    assert.equal(afterWh.json.subscription.state, 'ACTIVE');

    // 6. P0-B Project, Scope Security Controls & Quarantined Uploads
    const projRes = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/projects`, {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'FieldWork Pilot App',
        platform: 'android',
        framework: 'flutter',
        packageIdentifier: 'com.acme.fieldwork.pilot',
        defaultEnvironment: 'staging',
      },
    });
    assert.equal(projRes.status, 201);
    const projectId = projRes.json.id as string;

    // Create a public_insight scope (MUST NOT allow private static scans!)
    const publicScope = await reqJson(ctx.baseUrl, `/v1/projects/${projectId}/scopes`, {
      method: 'POST',
      token: tokenA,
      body: {
        environment: 'public_insight',
        packageIdentifier: 'com.acme.fieldwork.pilot',
        allowPrivateStaticAudit: true, // Server must force false for public_insight!
        ownerAttestation: 'Public store listing insight only for testing boundary.',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });
    assert.equal(publicScope.status, 201);
    assert.equal(publicScope.json.allowPrivateStaticAudit, false);

    // Create an authorized staging scope
    const stagingScope = await reqJson(ctx.baseUrl, `/v1/projects/${projectId}/scopes`, {
      method: 'POST',
      token: tokenA,
      body: {
        environment: 'staging',
        packageIdentifier: 'com.acme.fieldwork.pilot',
        allowedDomains: ['staging.fieldwork.example.test'],
        allowPrivateStaticAudit: true,
        ownerAttestation: 'Authorized synthetic FieldWork staging build owned by Agency A.',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      },
    });
    assert.equal(stagingScope.status, 201);
    const scopeId = stagingScope.json.id as string;

    // Negative quarantine test: malformed non-ZIP APK rejected at API quarantine boundary
    const badUpload = await uploadFixture(ctx.baseUrl, tokenA, projectId, 'malformed-not-zip.apk');
    assert.equal(badUpload.completeRes.status, 400);
    assert.equal(badUpload.completeRes.json.code, 'QUARANTINE_REJECTED');

    // Negative worker quarantine test: zip-slip APK rejected by worker & quota released
    const zipSlipUp = await uploadFixture(ctx.baseUrl, tokenA, projectId, 'path-traversal-zipslip.apk');
    assert.equal(zipSlipUp.completeRes.status, 200);
    const zipSlipRel = await reqJson(ctx.baseUrl, `/v1/projects/${projectId}/releases`, {
      method: 'POST',
      token: tokenA,
      body: { artifactId: zipSlipUp.artifactId, versionName: '0.0.1-evil', buildNumber: '1', environment: 'staging' },
    });
    const zipSlipRun = await reqJson(ctx.baseUrl, `/v1/releases/${zipSlipRel.json.id}/runs`, {
      method: 'POST',
      token: tokenA,
      body: { scopeId, modules: ['android_static_audit'] },
    });
    assert.equal(zipSlipRun.status, 201);
    const zipSlipFinal = await waitForRunTerminal(ctx.baseUrl, tokenA, zipSlipRun.json.id);
    assert.equal(zipSlipFinal.status, 'REJECTED');
    assert.match(zipSlipFinal.rejectionReason, /path traversal/i);

    // Upload seeded v1.0.0 APK
    const v1Up = await uploadFixture(ctx.baseUrl, tokenA, projectId, 'fieldwork-v1.0.0-seeded.apk');
    assert.equal(v1Up.completeRes.status, 200);
    const v1Rel = await reqJson(ctx.baseUrl, `/v1/projects/${projectId}/releases`, {
      method: 'POST',
      token: tokenA,
      body: { artifactId: v1Up.artifactId, versionName: '1.0.0', buildNumber: '101', environment: 'staging' },
    });
    assert.equal(v1Rel.status, 201);
    const baseReleaseId = v1Rel.json.id as string;

    // Public insight scope MUST be denied from running private scan
    const publicScanDenied = await reqJson(ctx.baseUrl, `/v1/releases/${baseReleaseId}/runs`, {
      method: 'POST',
      token: tokenA,
      body: { scopeId: publicScope.json.id, modules: ['android_static_audit'] },
    });
    assert.equal(publicScanDenied.status, 403);
    assert.equal(publicScanDenied.json.code, 'PUBLIC_MODE_PRIVATE_SCAN_DENIED');

    // Run real static scan on seeded v1.0.0 APK
    const runV1 = await reqJson(ctx.baseUrl, `/v1/releases/${baseReleaseId}/runs`, {
      method: 'POST',
      token: tokenA,
      body: { scopeId, modules: ['android_static_audit'] },
    });
    assert.equal(runV1.status, 201);
    const runV1Final = await waitForRunTerminal(ctx.baseUrl, tokenA, runV1.json.id);
    assert.equal(runV1Final.status, 'COMPLETED', `Unexpected runV1 failure: ${runV1Final.rejectionReason}`);

    const findingsV1 = await reqJson(ctx.baseUrl, `/v1/releases/${baseReleaseId}/findings`, { token: tokenA });
    assert.equal(findingsV1.status, 200);
    assert.ok(findingsV1.json.length >= 9);
    // Secret masking verification: synthetic secret must NEVER appear unmasked
    assert.equal(findingsV1.text.includes('SYNTH_TEST_KEY_99887766554433221100'), false);
    assert.equal(findingsV1.text.includes('***REDACTED***'), true);

    const gateV1 = await reqJson(ctx.baseUrl, `/v1/releases/${baseReleaseId}/gate`, { token: tokenA });
    assert.equal(gateV1.status, 200);
    assert.equal(gateV1.json.effectiveDecision, 'BLOCK');

    // JSON & HTML report export never leaks synthetic secret
    const jsonReport = await reqJson(ctx.baseUrl, `/v1/releases/${baseReleaseId}/report?format=json`, {
      token: tokenA,
    });
    assert.equal(jsonReport.status, 200);
    assert.equal(jsonReport.text.includes('SYNTH_TEST_KEY_99887766554433221100'), false);

    const htmlReport = await reqJson(ctx.baseUrl, `/v1/releases/${baseReleaseId}/report?format=html`, {
      token: tokenA,
    });
    assert.equal(htmlReport.status, 200);
    assert.equal(htmlReport.text.includes('SYNTH_TEST_KEY_99887766554433221100'), false);
    assert.equal(htmlReport.text.includes('BLOCK'), true);

    // 7. Upload & Scan Patched v1.1.0 APK -> Verify Comparison (RESOLVED_VERIFIED vs EXISTING)
    const v2Up = await uploadFixture(ctx.baseUrl, tokenA, projectId, 'fieldwork-v1.1.0-patched.apk');
    const v2Rel = await reqJson(ctx.baseUrl, `/v1/projects/${projectId}/releases`, {
      method: 'POST',
      token: tokenA,
      body: { artifactId: v2Up.artifactId, versionName: '1.1.0', buildNumber: '102', environment: 'staging' },
    });
    const candReleaseId = v2Rel.json.id as string;
    const runV2 = await reqJson(ctx.baseUrl, `/v1/releases/${candReleaseId}/runs`, {
      method: 'POST',
      token: tokenA,
      body: { scopeId, modules: ['android_static_audit'] },
    });
    const runV2Final = await waitForRunTerminal(ctx.baseUrl, tokenA, runV2.json.id);
    assert.equal(runV2Final.status, 'COMPLETED');

    const cmpFull = await reqJson(
      ctx.baseUrl,
      `/v1/projects/${projectId}/compare?base=${baseReleaseId}&candidate=${candReleaseId}`,
      { token: tokenA },
    );
    assert.equal(cmpFull.status, 200);
    assert.equal(cmpFull.json.comparableScope, true);
    assert.ok(cmpFull.json.counts.resolvedVerified >= 5);
    assert.ok(cmpFull.json.counts.existing >= 1); // allowBackup persisted

    // 8. Partial Coverage Comparison: Skipping a required rule marks finding NOT_RETESTED & Gate INCOMPLETE
    const v2PartialRel = await reqJson(ctx.baseUrl, `/v1/projects/${projectId}/releases`, {
      method: 'POST',
      token: tokenA,
      body: { artifactId: v2Up.artifactId, versionName: '1.1.0-partial', buildNumber: '103', environment: 'staging' },
    });
    const runPartial = await reqJson(ctx.baseUrl, `/v1/releases/${v2PartialRel.json.id}/runs`, {
      method: 'POST',
      token: tokenA,
      body: { scopeId, modules: ['android_static_audit'], disabledRuleIds: ['AND-CFG-001'] },
    });
    const runPartialFinal = await waitForRunTerminal(ctx.baseUrl, tokenA, runPartial.json.id);
    assert.equal(runPartialFinal.status, 'PARTIAL');

    const gatePartial = await reqJson(ctx.baseUrl, `/v1/releases/${v2PartialRel.json.id}/gate`, { token: tokenA });
    assert.equal(gatePartial.json.effectiveDecision, 'INCOMPLETE');
    assert.deepEqual(gatePartial.json.missingRequiredRuleIds, ['AND-CFG-001']);

    const cmpPartial = await reqJson(
      ctx.baseUrl,
      `/v1/projects/${projectId}/compare?base=${baseReleaseId}&candidate=${v2PartialRel.json.id}`,
      { token: tokenA },
    );
    assert.equal(cmpPartial.json.comparableScope, false);
    assert.ok(cmpPartial.json.counts.notRetested >= 1);

    // 9. Tenant Isolation Negative Tests: Tenant B cannot access ANY Tenant A resource
    const isoChecks = [
      `/v1/organizations/${orgA}/billing/status`,
      `/v1/organizations/${orgA}/billing/invoices`,
      `/v1/organizations/${orgA}/projects`,
      `/v1/projects/${projectId}`,
      `/v1/projects/${projectId}/scopes`,
      `/v1/projects/${projectId}/releases`,
      `/v1/runs/${runV1.json.id}`,
      `/v1/runs/${runV1.json.id}/coverage`,
      `/v1/releases/${baseReleaseId}/findings`,
      `/v1/releases/${baseReleaseId}/gate`,
      `/v1/releases/${baseReleaseId}/report?format=json`,
    ];
    for (const path of isoChecks) {
      const leakRes = await reqJson(ctx.baseUrl, path, { token: tokenB });
      assert.equal(leakRes.status, 403, `Expected 403 for Tenant B accessing ${path}, got ${leakRes.status}`);
    }

    // 10. Support Ticket with Consented Sanitized Diagnostics + Cross-Tenant Denial
    const ticket = await reqJson(ctx.baseUrl, `/v1/organizations/${orgA}/support/tickets`, {
      method: 'POST',
      token: tokenA,
      body: {
        category: 'scan_result',
        subject: 'Investigate debuggable rule on v1.0.0',
        description: 'Testing ticket with SYNTH_TEST_KEY_99887766554433221100 redacted',
        projectId,
        runId: runV1.json.id,
        attachSanitizedDiagnostics: true,
      },
    });
    assert.equal(ticket.status, 201);
    assert.equal(ticket.text.includes('SYNTH_TEST_KEY_99887766554433221100'), false);

    const crossTicket = await reqJson(
      ctx.baseUrl,
      `/v1/organizations/${orgA}/support/tickets/${ticket.json.id}`,
      { token: tokenB },
    );
    assert.equal(crossTicket.status, 403);

    // 11. Restricted Operator Console + Mandatory MFA Verification (Section 30)
    const customerAdminAttempt = await reqJson(ctx.baseUrl, '/v1/admin/overview', { token: tokenA });
    assert.equal(customerAdminAttempt.status, 403);

    const staff = await authService.createInternalStaffAccount({
      email: 'ops@appsentinel-internal.test',
      password: 'OpsPassword!2026',
      fullName: 'Internal Ops',
      staffRole: 'platform_admin',
    });

    // Login without TOTP fails
    const staffNoMfa = await reqJson(ctx.baseUrl, '/v1/auth/login', {
      method: 'POST',
      body: { email: 'ops@appsentinel-internal.test', password: 'OpsPassword!2026' },
    });
    assert.equal(staffNoMfa.status, 401);

    // Login WITH valid TOTP succeeds and grants verified operator console access
    const totp = generateTotpCode(staff.mfaSecret);
    const staffLogin = await reqJson(ctx.baseUrl, '/v1/auth/login', {
      method: 'POST',
      body: { email: 'ops@appsentinel-internal.test', password: 'OpsPassword!2026', totpCode: totp },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.json.accessToken as string;

    const adminOverview = await reqJson(ctx.baseUrl, '/v1/admin/overview', { token: staffToken });
    assert.equal(adminOverview.status, 200);
    assert.equal(adminOverview.json.kpis.organizationCount, 2);
    assert.equal(adminOverview.json.kpis.activePaidSubscriptions, 1);

    const adminCustomers = await reqJson(ctx.baseUrl, '/v1/admin/customers', { token: staffToken });
    assert.equal(adminCustomers.status, 200);
    assert.equal(adminCustomers.json.customers.length, 2);

    const adminRules = await reqJson(ctx.baseUrl, '/v1/admin/rules', { token: staffToken });
    assert.equal(adminRules.status, 200);
    assert.equal(adminRules.json.integrityVerified, true);

    const adminRecon = await reqJson(ctx.baseUrl, '/v1/admin/billing/reconcile', {
      method: 'POST',
      token: staffToken,
    });
    assert.equal(adminRecon.status, 200);
    assert.equal(adminRecon.json.status, 'COMPLETED');

    const adminAudit = await reqJson(ctx.baseUrl, '/v1/admin/audit', { token: staffToken });
    assert.equal(adminAudit.status, 200);
    assert.ok(adminAudit.json.length > 5);
  } finally {
    await ctx.app.close();
    rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});
