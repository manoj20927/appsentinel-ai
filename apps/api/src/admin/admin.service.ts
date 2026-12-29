import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { loadVerifiedRuleset } from '@appsentinel/rules';
import { DatabaseService } from '../db/database.service.js';
import { AuthService, type AuthUser } from '../auth/auth.service.js';
import { BillingService } from '../billing/billing.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ScansService } from '../scans/scans.service.js';
import { newUuid } from '../common/crypto.js';

@Injectable()
export class AdminService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
    private readonly scans: ScansService,
  ) {}

  async getOverview(actor: AuthUser) {
    this.auth.assertStaffRole(actor, [
      'platform_admin',
      'billing_ops',
      'support_agent',
      'infra_ops',
      'security_response',
      'rule_reviewer',
    ]);

    const orgsRes = await this.db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM organizations');
    const paidRes = await this.db.query<{ cnt: string; mrr_inr_minor: string }>(
      `SELECT COUNT(*)::text AS cnt,
              COALESCE(SUM(CASE
                WHEN pr.currency = 'INR' AND pr.billing_interval = 'month' THEN pr.amount_minor
                WHEN pr.currency = 'INR' AND pr.billing_interval = 'year' THEN pr.amount_minor / 12
                ELSE 0 END), 0)::text AS mrr_inr_minor
       FROM subscriptions s
       LEFT JOIN price_versions pr ON pr.id = s.price_version_id
       WHERE s.state IN ('ACTIVE', 'CANCEL_AT_PERIOD_END') AND COALESCE(pr.amount_minor, 0) > 0`,
    );
    const trialRes = await this.db.query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM subscriptions WHERE state = 'TRIALING'",
    );
    const jobsRes = await this.db.query<{ total: string; failed: string }>(
      `SELECT COUNT(*)::text AS total,
              SUM(CASE WHEN status IN ('FAILED', 'REJECTED') THEN 1 ELSE 0 END)::text AS failed
       FROM runs`,
    );
    const costRes = await this.db.query<{ est_cost_minor: string; scans_settled: string }>(
      `SELECT COALESCE(SUM(unit_cost_estimate_minor), 0)::text AS est_cost_minor,
              COALESCE(SUM(CASE WHEN meter = 'static_scans' THEN units ELSE 0 END), 0)::text AS scans_settled
       FROM usage_events`,
    );
    const alertsRes = await this.db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM usage_alerts');
    const openTickets = await this.db.query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM support_tickets WHERE status IN ('open', 'in_progress')",
    );

    const totalRuns = Number(jobsRes.rows[0]?.total ?? 0);
    const failedRuns = Number(jobsRes.rows[0]?.failed ?? 0);

    return {
      generatedAt: new Date().toISOString(),
      billingMode: 'sandbox',
      metricDefinitions: {
        verifiedSandboxMrrInrMinor:
          'Sum of monthly-equivalent INR minor units across ACTIVE/CANCEL_AT_PERIOD_END subscriptions in sandbox mode. Not realized cash or profit.',
        estimatedInternalWorkerCostMinor:
          'Internal modeled compute/storage cost estimate from settled usage_events (INR paise), not customer revenue.',
        jobFailureRatePct: 'Percentage of runs ending in FAILED or REJECTED over total runs.',
      },
      kpis: {
        organizationCount: Number(orgsRes.rows[0]?.cnt ?? 0),
        activePaidSubscriptions: Number(paidRes.rows[0]?.cnt ?? 0),
        activeTrials: Number(trialRes.rows[0]?.cnt ?? 0),
        verifiedSandboxMrrInrMinor: Number(paidRes.rows[0]?.mrr_inr_minor ?? 0),
        estimatedInternalWorkerCostMinor: Number(costRes.rows[0]?.est_cost_minor ?? 0),
        settledStaticScans: Number(costRes.rows[0]?.scans_settled ?? 0),
        totalRuns,
        failedRuns,
        jobFailureRatePct: totalRuns > 0 ? Math.round((failedRuns / totalRuns) * 1000) / 10 : 0,
        quotaAlertsCount: Number(alertsRes.rows[0]?.cnt ?? 0),
        openSupportTickets: Number(openTickets.rows[0]?.cnt ?? 0),
      },
    };
  }

  /**
   * Sanitized customer directory: explicitly excludes source, APK payloads, secrets, and raw findings.
   */
  async listCustomers(actor: AuthUser) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'billing_ops', 'support_agent']);
    const res = await this.db.query<{
      id: string;
      name: string;
      slug: string;
      status: string;
      created_at: Date | string;
      plan_tier: string | null;
      sub_state: string | null;
      period_end: Date | string | null;
      project_count: string;
      open_tickets: string;
    }>(
      `SELECT o.id, o.name, o.slug, o.status, o.created_at,
              pc.tier AS plan_tier, s.state AS sub_state, s.current_period_end AS period_end,
              (SELECT COUNT(*) FROM projects p WHERE p.organization_id = o.id)::text AS project_count,
              (SELECT COUNT(*) FROM support_tickets t WHERE t.organization_id = o.id AND t.status != 'resolved')::text AS open_tickets
       FROM organizations o
       LEFT JOIN LATERAL (
         SELECT * FROM subscriptions s2 WHERE s2.organization_id = o.id ORDER BY s2.updated_at DESC LIMIT 1
       ) s ON TRUE
       LEFT JOIN plan_versions pv ON pv.id = s.plan_version_id
       LEFT JOIN plan_catalog pc ON pc.id = pv.plan_id
       ORDER BY o.created_at DESC LIMIT 100`,
    );
    return {
      privacyNotice:
        'Operator directory exposes sanitized organization metadata only. Artifact binaries, source code, secrets, and private evidence are not accessible here.',
      customers: res.rows.map((c) => ({
        organizationId: c.id,
        name: c.name,
        slug: c.slug,
        status: c.status,
        planTier: c.plan_tier ?? 'free',
        subscriptionState: c.sub_state ?? 'FREE',
        currentPeriodEnd: c.period_end ? new Date(c.period_end).toISOString() : null,
        projectCount: Number(c.project_count),
        openSupportTickets: Number(c.open_tickets),
        createdAt: new Date(c.created_at).toISOString(),
      })),
    };
  }

  async getBillingOperations(actor: AuthUser) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'billing_ops']);
    const eventsRes = await this.db.query<{
      id: string;
      provider: string;
      provider_event_ref: string;
      organization_id: string | null;
      event_type: string;
      normalized_outcome: string;
      processed_at: Date | string;
    }>('SELECT id, provider, provider_event_ref, organization_id, event_type, normalized_outcome, processed_at FROM subscription_events ORDER BY processed_at DESC LIMIT 50');

    const reconRes = await this.db.query<{
      id: string;
      provider: string;
      status: string;
      checked_count: number;
      discrepancy_count: number;
      completed_at: Date | string | null;
    }>('SELECT id, provider, status, checked_count, discrepancy_count, completed_at FROM reconciliation_jobs ORDER BY started_at DESC LIMIT 20');

    return {
      billingMode: 'sandbox',
      recentWebhookEvents: eventsRes.rows.map((e) => ({
        id: e.id,
        provider: e.provider,
        providerEventRef: e.provider_event_ref,
        organizationId: e.organization_id,
        eventType: e.event_type,
        normalizedOutcome: e.normalized_outcome,
        processedAt: new Date(e.processed_at).toISOString(),
      })),
      reconciliationJobs: reconRes.rows.map((r) => ({
        id: r.id,
        provider: r.provider,
        status: r.status,
        checkedCount: r.checked_count,
        discrepancyCount: r.discrepancy_count,
        completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
      })),
    };
  }

  async triggerReconciliation(actor: AuthUser) {
    const staffRole = this.auth.assertStaffRole(actor, ['platform_admin', 'billing_ops']);
    const result = await this.billing.reconcileSandboxSubscriptions(actor.id);
    await this.audit.recordBilling({
      organizationId: null,
      actorUserId: actor.id,
      actorRole: staffRole,
      action: 'reconciliation_triggered',
      reason: 'Operator initiated billing state reconciliation',
      metadata: { checkedCount: result.checkedCount, discrepancyCount: result.discrepancyCount },
    });
    return result;
  }

  async getUsageOperations(actor: AuthUser) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'billing_ops', 'infra_ops']);
    const meterAgg = await this.db.query<{ meter: string; total_units: string; est_cost_minor: string; event_count: string }>(
      `SELECT meter, COALESCE(SUM(units),0)::text AS total_units,
              COALESCE(SUM(unit_cost_estimate_minor),0)::text AS est_cost_minor,
              COUNT(*)::text AS event_count
       FROM usage_events GROUP BY meter ORDER BY meter ASC`,
    );
    const activeReservations = await this.db.query<{ meter: string; total_reserved: string; cnt: string }>(
      `SELECT meter, COALESCE(SUM(reserved_units),0)::text AS total_reserved, COUNT(*)::text AS cnt
       FROM usage_reservations WHERE status = 'RESERVED' GROUP BY meter`,
    );
    return {
      aggregatedMeters: meterAgg.rows.map((m) => ({
        meter: m.meter,
        settledUnits: Number(m.total_units),
        estimatedInternalCostMinor: Number(m.est_cost_minor),
        eventCount: Number(m.event_count),
      })),
      activeReservations: activeReservations.rows.map((r) => ({
        meter: r.meter,
        reservedUnits: Number(r.total_reserved),
        openCount: Number(r.cnt),
      })),
    };
  }

  async listJobs(actor: AuthUser) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'infra_ops', 'support_agent']);
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      release_id: string;
      status: string;
      scanner_name: string | null;
      scanner_version: string | null;
      ruleset_version: string | null;
      rejection_reason: string | null;
      created_at: Date | string;
      completed_at: Date | string | null;
    }>(
      `SELECT id, organization_id, release_id, status, scanner_name, scanner_version,
              ruleset_version, rejection_reason, created_at, completed_at
       FROM runs ORDER BY created_at DESC LIMIT 50`,
    );
    return res.rows.map((j) => ({
      runId: j.id,
      organizationId: j.organization_id,
      releaseId: j.release_id,
      status: j.status,
      scannerName: j.scanner_name,
      scannerVersion: j.scanner_version,
      rulesetVersion: j.ruleset_version,
      sanitizedError: j.rejection_reason,
      createdAt: new Date(j.created_at).toISOString(),
      completedAt: j.completed_at ? new Date(j.completed_at).toISOString() : null,
    }));
  }

  /**
   * Safe idempotent operator retry (Section 30.3): re-validates scope & quota, never downloads artifact or marks failed scan passed.
   */
  async retryFailedJob(actor: AuthUser, runId: string, reason: string) {
    const staffRole = this.auth.assertStaffRole(actor, ['platform_admin', 'infra_ops', 'support_agent']);
    if (!reason || reason.trim().length < 6) {
      throw new BadRequestException('Operator retry requires an auditable reason (min 6 characters).');
    }

    const res = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      release_id: string;
      scope_id: string;
      status: string;
      disabled_rules_json: string[];
      storage_key: string;
      actual_size_bytes: string;
      package_identifier: string;
      scope_expires_at: Date | string;
      scope_revoked_at: Date | string | null;
      allow_private_static_audit: boolean;
    }>(
      `SELECT r.id, r.organization_id, r.project_id, r.release_id, r.scope_id, r.status,
              r.disabled_rules_json, a.storage_key, a.actual_size_bytes,
              s.package_identifier, s.expires_at AS scope_expires_at,
              s.revoked_at AS scope_revoked_at, s.allow_private_static_audit
       FROM runs r
       JOIN releases rel ON rel.id = r.release_id
       JOIN artifacts a ON a.id = rel.artifact_id
       JOIN scopes s ON s.id = r.scope_id
       WHERE r.id = $1`,
      [runId],
    );
    const run = res.rows[0];
    if (!run) throw new NotFoundException('Run not found.');
    if (run.status !== 'FAILED') {
      throw new BadRequestException(`Only FAILED runs can be retried by operators (current=${run.status}).`);
    }
    if (run.scope_revoked_at || new Date(run.scope_expires_at) <= new Date() || !run.allow_private_static_audit) {
      throw new BadRequestException('Cannot retry run: original authorization scope is no longer valid.');
    }

    const retryIdempotencyKey = `op_retry_${runId}_${Date.now()}`;
    const newRunId = newUuid();

    // Must pass exact same entitlement & quota reservation gate — operators cannot bypass tenant quotas
    const { reservationId } = await this.billing.reserveStaticScanUsage({
      organizationId: run.organization_id,
      artifactSizeBytes: Number(run.actual_size_bytes),
      idempotencyKey: retryIdempotencyKey,
      resourceRef: newRunId,
    });

    await this.db.query(
      `INSERT INTO runs (
        id, organization_id, project_id, release_id, scope_id, status,
        modules_json, disabled_rules_json, idempotency_key, reservation_id, triggered_by_user_id
      ) VALUES ($1,$2,$3,$4,$5,'QUEUED','["android_static_audit"]'::jsonb,$6::jsonb,$7,$8,$9)`,
      [
        newRunId,
        run.organization_id,
        run.project_id,
        run.release_id,
        run.scope_id,
        JSON.stringify(run.disabled_rules_json),
        retryIdempotencyKey,
        reservationId,
        actor.id,
      ],
    );

    await this.audit.record({
      organizationId: run.organization_id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: staffRole,
      action: 'admin.job_retried',
      resourceType: 'run',
      resourceId: newRunId,
      details: { originalRunId: runId, reason: reason.trim() },
    });

    void this.scans.executeStaticWorker({
      runId: newRunId,
      organizationId: run.organization_id,
      projectId: run.project_id,
      releaseId: run.release_id,
      storageKey: run.storage_key,
      expectedPackage: run.package_identifier,
      disabledRuleIds: run.disabled_rules_json,
      idempotencyKey: retryIdempotencyKey,
      actualSizeBytes: Number(run.actual_size_bytes),
    });

    return { originalRunId: runId, retryRunId: newRunId, status: 'QUEUED' };
  }

  async getRulesCatalog(actor: AuthUser) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'rule_reviewer', 'security_response', 'infra_ops']);
    const { ruleset, manifest } = loadVerifiedRuleset();
    return {
      integrityVerified: true,
      manifest,
      standardReference: ruleset.standardReference,
      rules: ruleset.rules,
      advisories: ruleset.vulnerableDependencyAdvisories,
    };
  }

  async listFeatureFlags(actor: AuthUser) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'infra_ops', 'security_response']);
    const res = await this.db.query<{
      key: string;
      description: string;
      enabled: boolean;
      rollout_scope: string;
      allowed_org_ids_json: string[];
      cannot_bypass_safety: boolean;
      updated_at: Date | string;
    }>('SELECT * FROM feature_flags ORDER BY key ASC');
    return res.rows.map((f) => ({
      key: f.key,
      description: f.description,
      enabled: f.enabled,
      rolloutScope: f.rollout_scope,
      allowedOrgIds: f.allowed_org_ids_json,
      cannotBypassSafety: f.cannot_bypass_safety,
      updatedAt: new Date(f.updated_at).toISOString(),
    }));
  }

  async updateFeatureFlag(
    actor: AuthUser,
    key: string,
    input: { enabled: boolean; rolloutScope?: string; allowedOrgIds?: string[]; reason: string },
  ) {
    const staffRole = this.auth.assertStaffRole(actor, ['platform_admin', 'infra_ops', 'security_response']);
    const existing = await this.db.query<{ key: string }>('SELECT key FROM feature_flags WHERE key = $1', [key]);
    if (!existing.rows[0]) throw new NotFoundException(`Feature flag '${key}' not found.`);

    await this.db.query(
      `UPDATE feature_flags
       SET enabled = $1,
           rollout_scope = COALESCE($2::text, rollout_scope),
           allowed_org_ids_json = COALESCE($3::jsonb, allowed_org_ids_json),
           updated_by_user_id = $4,
           updated_at = NOW()
       WHERE key = $5`,
      [
        input.enabled,
        input.rolloutScope ?? null,
        input.allowedOrgIds ? JSON.stringify(input.allowedOrgIds) : null,
        actor.id,
        key,
      ],
    );

    await this.audit.record({
      organizationId: null,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: staffRole,
      action: 'admin.feature_flag_updated',
      resourceType: 'feature_flag',
      resourceId: key,
      details: { enabled: input.enabled, rolloutScope: input.rolloutScope ?? null, reason: input.reason },
    });

    return this.listFeatureFlags(actor);
  }

  async listSupportTickets(actor: AuthUser) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'support_agent', 'security_response']);
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      org_name: string;
      category: string;
      subject: string;
      description_redacted: string;
      status: string;
      priority: string;
      correlation_id: string;
      diagnostics_bundle_json: Record<string, unknown> | null;
      created_at: Date | string;
    }>(
      `SELECT t.*, o.name AS org_name
       FROM support_tickets t
       JOIN organizations o ON o.id = t.organization_id
       ORDER BY t.created_at DESC LIMIT 50`,
    );
    return res.rows.map((t) => ({
      id: t.id,
      organizationId: t.organization_id,
      organizationName: t.org_name,
      category: t.category,
      subject: t.subject,
      descriptionRedacted: t.description_redacted,
      status: t.status,
      priority: t.priority,
      correlationId: t.correlation_id,
      diagnosticsBundle: t.diagnostics_bundle_json,
      createdAt: new Date(t.created_at).toISOString(),
    }));
  }

  async updateSupportTicketStatus(actor: AuthUser, ticketId: string, status: string) {
    const staffRole = this.auth.assertStaffRole(actor, ['platform_admin', 'support_agent']);
    if (!['open', 'waiting', 'in_progress', 'resolved'].includes(status)) {
      throw new BadRequestException('Invalid support ticket status.');
    }
    const res = await this.db.query<{ organization_id: string }>(
      'UPDATE support_tickets SET status = $1, assigned_staff_user_id = $2, updated_at = NOW() WHERE id = $3 RETURNING organization_id',
      [status, actor.id, ticketId],
    );
    if (!res.rows[0]) throw new NotFoundException('Support ticket not found.');

    await this.audit.record({
      organizationId: res.rows[0].organization_id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: staffRole,
      action: 'admin.support_ticket_updated',
      resourceType: 'support_ticket',
      resourceId: ticketId,
      details: { status },
    });
    return { ticketId, status };
  }

  async listAuditEvents(actor: AuthUser, organizationId?: string) {
    this.auth.assertStaffRole(actor, ['platform_admin', 'security_response', 'billing_ops']);
    const res = organizationId
      ? await this.db.query(
          'SELECT * FROM audit_events WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 100',
          [organizationId],
        )
      : await this.db.query('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 100');

    return res.rows.map((e: Record<string, unknown>) => ({
      id: e.id,
      organizationId: e.organization_id,
      actorEmail: e.actor_email,
      actorRole: e.actor_role,
      action: e.action,
      resourceType: e.resource_type,
      resourceId: e.resource_id,
      correlationId: e.correlation_id,
      details: e.details_json,
      createdAt: new Date(String(e.created_at)).toISOString(),
    }));
  }
}
