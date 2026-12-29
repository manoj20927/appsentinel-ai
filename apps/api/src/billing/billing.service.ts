import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  CurrencyCode,
  PlanCatalogItem,
  PlanFeatures,
  PlanQuotas,
  PreflightEstimate,
  SubscriptionState,
  UpdateSpendingPolicyInput,
  UsageMeter,
  UsageMeterSummary,
} from '@appsentinel/contracts';
import { evaluateSubscriptionEntitlement } from '@appsentinel/policy';
import { DatabaseService, type DbExecutor } from '../db/database.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthService, type AuthUser } from '../auth/auth.service.js';
import {
  SandboxFakeBillingAdapter,
  UnconfiguredSandboxAdapter,
  type BillingProviderAdapter,
} from './billing.adapter.js';
import { newUuid } from '../common/crypto.js';

export interface ActiveEntitlement {
  organizationId: string;
  subscriptionId: string;
  planVersionId: string;
  planTier: string;
  planName: string;
  state: SubscriptionState;
  features: PlanFeatures;
  quotas: PlanQuotas;
  periodStart: string;
  periodEnd: string;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: string | null;
}

export interface SpendingPolicyRecord {
  hardCapEnabled: boolean;
  allowPaidOverage: boolean;
  overageCapMinor: number;
  currency: CurrencyCode;
  softAlertThresholdsPct: number[];
  maxStaticScansPerMonth: number | null;
  maxArtifactBytesPerScan: number | null;
  updatedAt: string;
}

@Injectable()
export class BillingService {
  public readonly sandboxAdapter: SandboxFakeBillingAdapter;
  private readonly adapters: Map<string, BillingProviderAdapter>;

  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {
    this.sandboxAdapter = new SandboxFakeBillingAdapter();
    this.adapters = new Map<string, BillingProviderAdapter>([
      [this.sandboxAdapter.providerId, this.sandboxAdapter],
      ['stripe_sandbox', new UnconfiguredSandboxAdapter('stripe_sandbox')],
      ['razorpay_sandbox', new UnconfiguredSandboxAdapter('razorpay_sandbox')],
    ]);
  }

  getAdapter(providerId: string): BillingProviderAdapter {
    const adapter = this.adapters.get(providerId);
    if (!adapter) {
      throw new BadRequestException(`Unsupported billing provider '${providerId}'.`);
    }
    return adapter;
  }

  async getPublicPlanCatalog(): Promise<{ billingMode: 'sandbox'; notice: string; plans: PlanCatalogItem[] }> {
    const plansRes = await this.db.query<{
      plan_id: string;
      tier: PlanCatalogItem['tier'];
      name: string;
      summary: string;
      is_pilot_hypothesis: boolean;
      plan_version_id: string;
      version_number: number;
      features_json: PlanFeatures;
      planned_features_json: string[];
      quotas_json: PlanQuotas;
    }>(
      `SELECT pc.id AS plan_id, pc.tier, pc.name, pc.summary, pc.is_pilot_hypothesis,
              pv.id AS plan_version_id, pv.version_number, pv.features_json,
              pv.planned_features_json, pv.quotas_json
       FROM plan_catalog pc
       JOIN plan_versions pv ON pv.plan_id = pc.id AND pv.active = TRUE
       ORDER BY CASE pc.tier WHEN 'free' THEN 1 WHEN 'developer' THEN 2 WHEN 'team' THEN 3 ELSE 4 END`,
    );

    const pricesRes = await this.db.query<{
      id: string;
      plan_version_id: string;
      provider: string;
      provider_price_ref: string;
      currency: CurrencyCode;
      amount_minor: string;
      billing_interval: 'month' | 'year';
      tax_note: string;
      active: boolean;
    }>('SELECT * FROM price_versions WHERE active = TRUE ORDER BY currency ASC, amount_minor ASC');

    const pricesByPlan = new Map<string, PlanCatalogItem['prices']>();
    for (const pr of pricesRes.rows) {
      const list = pricesByPlan.get(pr.plan_version_id) ?? [];
      list.push({
        id: pr.id,
        planVersionId: pr.plan_version_id,
        provider: pr.provider,
        providerPriceRef: pr.provider_price_ref,
        currency: pr.currency,
        amountMinor: Number(pr.amount_minor),
        interval: pr.billing_interval,
        taxNote: pr.tax_note,
        active: pr.active,
      });
      pricesByPlan.set(pr.plan_version_id, list);
    }

    return {
      billingMode: 'sandbox',
      notice:
        'Sandbox test mode only. Prices are unvalidated pilot hypotheses; no live payment account is connected and no real charges occur.',
      plans: plansRes.rows.map((p) => ({
        planId: p.plan_id,
        tier: p.tier,
        name: p.name,
        summary: p.summary,
        planVersionId: p.plan_version_id,
        versionNumber: p.version_number,
        features: p.features_json,
        plannedFeatures: p.planned_features_json,
        quotas: p.quotas_json,
        prices: pricesByPlan.get(p.plan_version_id) ?? [],
        isPilotHypothesis: p.is_pilot_hypothesis,
      })),
    };
  }

  async getActiveEntitlement(organizationId: string, executor?: DbExecutor): Promise<ActiveEntitlement> {
    const db = executor ?? this.db;
    const res = await db.query<{
      subscription_id: string;
      plan_version_id: string;
      tier: string;
      plan_name: string;
      state: SubscriptionState;
      features_json: PlanFeatures;
      quotas_json: PlanQuotas;
      current_period_start: Date | string;
      current_period_end: Date | string;
      cancel_at_period_end: boolean;
      grace_ends_at: Date | string | null;
    }>(
      `SELECT s.id AS subscription_id, s.plan_version_id, pc.tier, pc.name AS plan_name,
              s.state, pv.features_json, pv.quotas_json,
              s.current_period_start, s.current_period_end, s.cancel_at_period_end, s.grace_ends_at
       FROM subscriptions s
       JOIN plan_versions pv ON pv.id = s.plan_version_id
       JOIN plan_catalog pc ON pc.id = pv.plan_id
       WHERE s.organization_id = $1
       ORDER BY s.updated_at DESC, s.created_at DESC
       LIMIT 1`,
      [organizationId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new NotFoundException('No subscription record found for organization.');
    }
    return {
      organizationId,
      subscriptionId: row.subscription_id,
      planVersionId: row.plan_version_id,
      planTier: row.tier,
      planName: row.plan_name,
      state: row.state,
      features: row.features_json,
      quotas: row.quotas_json,
      periodStart: new Date(row.current_period_start).toISOString(),
      periodEnd: new Date(row.current_period_end).toISOString(),
      cancelAtPeriodEnd: row.cancel_at_period_end,
      graceEndsAt: row.grace_ends_at ? new Date(row.grace_ends_at).toISOString() : null,
    };
  }

  async getSpendingPolicy(organizationId: string, executor?: DbExecutor): Promise<SpendingPolicyRecord> {
    const db = executor ?? this.db;
    const res = await db.query<{
      hard_cap_enabled: boolean;
      allow_paid_overage: boolean;
      overage_cap_minor: string;
      currency: CurrencyCode;
      soft_alert_thresholds_json: number[];
      max_static_scans_per_month: number | null;
      max_artifact_bytes_per_scan: string | null;
      updated_at: Date | string;
    }>('SELECT * FROM spending_policies WHERE organization_id = $1', [organizationId]);
    const row = res.rows[0];
    if (!row) {
      return {
        hardCapEnabled: true,
        allowPaidOverage: false,
        overageCapMinor: 0,
        currency: 'INR',
        softAlertThresholdsPct: [70, 90, 100],
        maxStaticScansPerMonth: null,
        maxArtifactBytesPerScan: null,
        updatedAt: new Date().toISOString(),
      };
    }
    return {
      hardCapEnabled: row.hard_cap_enabled,
      allowPaidOverage: row.allow_paid_overage,
      overageCapMinor: Number(row.overage_cap_minor),
      currency: row.currency,
      softAlertThresholdsPct: row.soft_alert_thresholds_json,
      maxStaticScansPerMonth: row.max_static_scans_per_month,
      maxArtifactBytesPerScan: row.max_artifact_bytes_per_scan ? Number(row.max_artifact_bytes_per_scan) : null,
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async getBillingStatus(actor: AuthUser, organizationId: string) {
    await this.auth.assertOrgRole(actor, organizationId);
    const entitlement = await this.getActiveEntitlement(organizationId);
    const policy = await this.getSpendingPolicy(organizationId);
    const usage = await this.computeUsageSummaries(organizationId, entitlement, policy);

    const subRes = await this.db.query<{
      id: string;
      provider: string;
      provider_subscription_ref: string | null;
      price_version_id: string | null;
      amount_minor: string | null;
      currency: CurrencyCode | null;
      billing_interval: string | null;
    }>(
      `SELECT s.id, s.provider, s.provider_subscription_ref, s.price_version_id,
              pr.amount_minor, pr.currency, pr.billing_interval
       FROM subscriptions s
       LEFT JOIN price_versions pr ON pr.id = s.price_version_id
       WHERE s.id = $1`,
      [entitlement.subscriptionId],
    );

    const pendingCheckout = await this.db.query<{
      id: string;
      provider_session_ref: string;
      price_version_id: string;
      status: string;
      expires_at: Date | string;
    }>(
      `SELECT id, provider_session_ref, price_version_id, status, expires_at
       FROM billing_checkout_sessions
       WHERE organization_id = $1 AND status = 'PENDING' AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [organizationId],
    );

    const alertsRes = await this.db.query<{
      id: string;
      meter: UsageMeter;
      threshold_pct: number;
      message: string;
      created_at: Date | string;
    }>(
      `SELECT id, meter, threshold_pct, message, created_at
       FROM usage_alerts
       WHERE organization_id = $1
       ORDER BY created_at DESC LIMIT 10`,
      [organizationId],
    );

    const subRow = subRes.rows[0];
    return {
      billingMode: 'sandbox',
      organizationId,
      subscription: {
        id: entitlement.subscriptionId,
        planVersionId: entitlement.planVersionId,
        planTier: entitlement.planTier,
        planName: entitlement.planName,
        state: entitlement.state,
        provider: subRow?.provider ?? 'sandbox_fake',
        providerSubscriptionRef: subRow?.provider_subscription_ref ?? null,
        priceVersionId: subRow?.price_version_id ?? null,
        amountMinor: subRow?.amount_minor ? Number(subRow.amount_minor) : 0,
        currency: subRow?.currency ?? 'INR',
        interval: subRow?.billing_interval ?? 'month',
        currentPeriodStart: entitlement.periodStart,
        currentPeriodEnd: entitlement.periodEnd,
        cancelAtPeriodEnd: entitlement.cancelAtPeriodEnd,
        graceEndsAt: entitlement.graceEndsAt,
      },
      entitlements: {
        features: entitlement.features,
        quotas: entitlement.quotas,
      },
      spendingPolicy: policy,
      usage,
      alerts: alertsRes.rows.map((a) => ({
        id: a.id,
        meter: a.meter,
        thresholdPct: a.threshold_pct,
        message: a.message,
        createdAt: new Date(a.created_at).toISOString(),
      })),
      pendingCheckout: pendingCheckout.rows[0]
        ? {
            id: pendingCheckout.rows[0].id,
            providerSessionRef: pendingCheckout.rows[0].provider_session_ref,
            priceVersionId: pendingCheckout.rows[0].price_version_id,
            status: pendingCheckout.rows[0].status,
            expiresAt: new Date(pendingCheckout.rows[0].expires_at).toISOString(),
          }
        : null,
    };
  }

  async createCheckoutSession(
    actor: AuthUser,
    organizationId: string,
    input: { priceVersionId: string; provider?: string; idempotencyKey?: string },
  ) {
    const role = await this.auth.assertOrgRole(actor, organizationId, ['owner', 'billing_admin']);
    const providerId = input.provider ?? 'sandbox_fake';
    const adapter = this.getAdapter(providerId);

    const priceRes = await this.db.query<{
      id: string;
      plan_version_id: string;
      provider: string;
      provider_price_ref: string;
      currency: CurrencyCode;
      amount_minor: string;
      billing_interval: 'month' | 'year';
      tier: string;
      plan_name: string;
    }>(
      `SELECT pr.id, pr.plan_version_id, pr.provider, pr.provider_price_ref, pr.currency,
              pr.amount_minor, pr.billing_interval, pc.tier, pc.name AS plan_name
       FROM price_versions pr
       JOIN plan_versions pv ON pv.id = pr.plan_version_id
       JOIN plan_catalog pc ON pc.id = pv.plan_id
       WHERE pr.id = $1 AND pr.active = TRUE AND pv.active = TRUE`,
      [input.priceVersionId],
    );
    const price = priceRes.rows[0];
    if (!price) {
      throw new NotFoundException('Active price version not found.');
    }
    if (Number(price.amount_minor) === 0) {
      throw new BadRequestException('Free plan does not require a paid checkout session.');
    }

    const idempotencyKey = input.idempotencyKey ?? `chk_${organizationId}_${price.id}_${Date.now()}`;
    const existing = await this.db.query<{
      id: string;
      provider_session_ref: string;
      status: string;
      expires_at: Date | string;
    }>(
      'SELECT id, provider_session_ref, status, expires_at FROM billing_checkout_sessions WHERE idempotency_key = $1 AND organization_id = $2',
      [idempotencyKey, organizationId],
    );
    if (existing.rows[0]) {
      return {
        checkoutSessionId: existing.rows[0].id,
        provider: providerId,
        providerSessionRef: existing.rows[0].provider_session_ref,
        status: existing.rows[0].status,
        expiresAt: new Date(existing.rows[0].expires_at).toISOString(),
        amountMinor: Number(price.amount_minor),
        currency: price.currency,
        interval: price.billing_interval,
        planName: price.plan_name,
        mode: 'sandbox' as const,
        hostedCheckoutUrl: `${process.env.DASHBOARD_ORIGIN ?? 'http://localhost:3000'}/sandbox-checkout?session=${encodeURIComponent(existing.rows[0].provider_session_ref)}&org=${encodeURIComponent(organizationId)}&price=${encodeURIComponent(price.id)}`,
        notice: 'Browser return alone does not activate paid entitlements; verified gateway webhook is required.',
      };
    }

    const acctRes = await this.db.query<{ provider_customer_ref: string }>(
      'SELECT provider_customer_ref FROM billing_accounts WHERE organization_id = $1',
      [organizationId],
    );
    const providerCustomerRef = acctRes.rows[0]?.provider_customer_ref;
    if (!providerCustomerRef) {
      throw new NotFoundException('Billing account not found for organization.');
    }

    const session = await adapter.createCheckoutSession({
      organizationId,
      providerCustomerRef,
      priceVersionId: price.id,
      providerPriceRef: price.provider_price_ref,
      amountMinor: Number(price.amount_minor),
      currency: price.currency,
      interval: price.billing_interval,
      idempotencyKey,
      returnUrl: `${process.env.DASHBOARD_ORIGIN ?? 'http://localhost:3000'}/app/${organizationId}/billing`,
    });

    const checkoutId = newUuid();
    await this.db.withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO billing_checkout_sessions (
          id, organization_id, price_version_id, provider, provider_session_ref,
          idempotency_key, status, created_by_user_id, expires_at
        ) VALUES ($1,$2,$3,$4,$5,$6,'PENDING',$7,$8)`,
        [
          checkoutId,
          organizationId,
          price.id,
          adapter.providerId,
          session.providerSessionRef,
          idempotencyKey,
          actor.id,
          session.expiresAt,
        ],
      );

      await this.audit.recordBilling(
        {
          organizationId,
          actorUserId: actor.id,
          actorRole: role,
          action: 'checkout_session_created',
          reason: `Initiated sandbox checkout for ${price.plan_name} (${price.id})`,
          metadata: {
            priceVersionId: price.id,
            amountMinor: Number(price.amount_minor),
            currency: price.currency,
            providerSessionRef: session.providerSessionRef,
          },
        },
        tx,
      );
    });

    return {
      checkoutSessionId: checkoutId,
      provider: session.provider,
      providerSessionRef: session.providerSessionRef,
      hostedCheckoutUrl: session.hostedCheckoutUrl,
      status: 'CHECKOUT_PENDING',
      expiresAt: session.expiresAt,
      amountMinor: Number(price.amount_minor),
      currency: price.currency,
      interval: price.billing_interval,
      planName: price.plan_name,
      mode: 'sandbox' as const,
      notice:
        'Browser redirect shows PROCESSING only. Paid entitlement activates strictly after signed webhook verification.',
    };
  }

  /**
   * Authoritative signed webhook processor (Section 26.2 step 6 & Section 26.7).
   */
  async processWebhook(
    providerId: string,
    rawBody: string,
    headers: Record<string, string | undefined>,
  ): Promise<{ accepted: boolean; duplicate: boolean; ignoredOutOfOrder: boolean; state: SubscriptionState | null }> {
    const adapter = this.getAdapter(providerId);
    let event;
    try {
      event = adapter.verifyWebhookAndNormalize(rawBody, headers);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WEBHOOK_VERIFICATION_FAILED';
      throw new ForbiddenException({
        code: msg,
        message: 'Billing webhook signature or payload verification failed.',
      });
    }

    return this.db.withTransaction(async (tx) => {
      // 1. Deduplicate provider event ID
      const dup = await tx.query<{ id: string }>(
        'SELECT id FROM subscription_events WHERE provider_event_ref = $1',
        [event.providerEventRef],
      );
      if (dup.rows.length > 0) {
        return { accepted: true, duplicate: true, ignoredOutOfOrder: false, state: null };
      }

      // 2. Verify organization & billing account binding (reject customer crossover)
      const acctRes = await tx.query<{ organization_id: string; provider_customer_ref: string }>(
        'SELECT organization_id, provider_customer_ref FROM billing_accounts WHERE organization_id = $1',
        [event.organizationId],
      );
      const acct = acctRes.rows[0];
      if (!acct) {
        throw new ForbiddenException('Webhook organization reference does not exist.');
      }
      if (event.providerCustomerRef && acct.provider_customer_ref !== event.providerCustomerRef) {
        throw new ForbiddenException('Webhook customer reference does not match organization billing account.');
      }

      // 3. Load current subscription & check out-of-order timestamp
      const subRes = await tx.query<{
        id: string;
        plan_version_id: string;
        price_version_id: string | null;
        state: SubscriptionState;
        last_provider_event_at: Date | string | null;
      }>(
        `SELECT id, plan_version_id, price_version_id, state, last_provider_event_at
         FROM subscriptions WHERE organization_id = $1
         ORDER BY updated_at DESC LIMIT 1`,
        [event.organizationId],
      );
      const currentSub = subRes.rows[0];
      if (!currentSub) {
        throw new NotFoundException('Subscription not found for organization.');
      }

      const eventTime = new Date(event.eventOccurredAt);
      if (
        currentSub.last_provider_event_at &&
        eventTime.getTime() < new Date(currentSub.last_provider_event_at).getTime()
      ) {
        await tx.query(
          `INSERT INTO subscription_events (
            id, provider, provider_event_ref, organization_id, event_type,
            event_occurred_at, normalized_outcome, payload_redacted_json
          ) VALUES ($1,$2,$3,$4,$5,$6,'IGNORED_OUT_OF_ORDER',$7::jsonb)`,
          [
            newUuid(),
            event.provider,
            event.providerEventRef,
            event.organizationId,
            event.eventType,
            eventTime.toISOString(),
            JSON.stringify(event.redactedSummary),
          ],
        );
        return { accepted: true, duplicate: false, ignoredOutOfOrder: true, state: currentSub.state };
      }

      // 4. Resolve authoritative plan_version_id from server price_versions (never trust client-supplied quota)
      let targetPlanVersionId = currentSub.plan_version_id;
      let targetPriceVersionId = currentSub.price_version_id;
      let invoiceAmountMinor = event.invoiceAmountMinor ?? 0;
      let invoiceCurrency: CurrencyCode = event.invoiceCurrency ?? 'INR';

      if (event.providerSessionRef) {
        const chk = await tx.query<{ organization_id: string; price_version_id: string }>(
          'SELECT organization_id, price_version_id FROM billing_checkout_sessions WHERE provider_session_ref = $1',
          [event.providerSessionRef],
        );
        if (chk.rows[0]) {
          if (chk.rows[0].organization_id !== event.organizationId) {
            throw new ForbiddenException('Checkout session does not belong to webhook organization.');
          }
          targetPriceVersionId = chk.rows[0].price_version_id;
          await tx.query(
            `UPDATE billing_checkout_sessions SET status = 'COMPLETED', updated_at = NOW()
             WHERE provider_session_ref = $1`,
            [event.providerSessionRef],
          );
        }
      } else if (event.priceVersionId) {
        targetPriceVersionId = event.priceVersionId;
      }

      if (targetPriceVersionId) {
        const pr = await tx.query<{
          plan_version_id: string;
          amount_minor: string;
          currency: CurrencyCode;
        }>('SELECT plan_version_id, amount_minor, currency FROM price_versions WHERE id = $1', [
          targetPriceVersionId,
        ]);
        if (pr.rows[0]) {
          targetPlanVersionId = pr.rows[0].plan_version_id;
          if (!invoiceAmountMinor) invoiceAmountMinor = Number(pr.rows[0].amount_minor);
          invoiceCurrency = pr.rows[0].currency;
        }
      }

      // Downgrade back to free plan version if cancelled/expired/refunded
      if (event.targetState === 'CANCELLED' || event.targetState === 'EXPIRED') {
        targetPlanVersionId = 'pv_free_v1';
      }

      const graceEndsAt =
        event.targetState === 'PAST_DUE'
          ? new Date(eventTime.getTime() + 7 * 24 * 60 * 60_000).toISOString()
          : null;

      await tx.query(
        `UPDATE subscriptions
         SET plan_version_id = $1,
             price_version_id = $2,
             provider = $3,
             provider_subscription_ref = $4,
             state = $5,
             current_period_start = $6,
             current_period_end = $7,
             cancel_at_period_end = $8,
             grace_ends_at = $9,
             last_provider_event_at = $10,
             updated_at = NOW()
         WHERE id = $11`,
        [
          targetPlanVersionId,
          targetPriceVersionId,
          event.provider,
          event.providerSubscriptionRef,
          event.targetState,
          event.periodStart,
          event.periodEnd,
          Boolean(event.cancelAtPeriodEnd),
          graceEndsAt,
          eventTime.toISOString(),
          currentSub.id,
        ],
      );

      // Refresh immutable entitlement snapshot
      const pv = await tx.query<{ features_json: PlanFeatures; quotas_json: PlanQuotas }>(
        'SELECT features_json, quotas_json FROM plan_versions WHERE id = $1',
        [targetPlanVersionId],
      );
      if (pv.rows[0]) {
        await tx.query(
          `INSERT INTO entitlement_snapshots (
            id, organization_id, subscription_id, plan_version_id, state, features_json, quotas_json, effective_from
          ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,NOW())`,
          [
            newUuid(),
            event.organizationId,
            currentSub.id,
            targetPlanVersionId,
            event.targetState,
            JSON.stringify(pv.rows[0].features_json),
            JSON.stringify(pv.rows[0].quotas_json),
          ],
        );
      }

      // Record invoice if applicable
      if (
        event.eventType === 'checkout.completed' ||
        event.eventType === 'invoice.paid' ||
        event.eventType === 'invoice.payment_failed' ||
        event.eventType === 'charge.refunded'
      ) {
        const invRef = event.invoiceRef ?? `inv_${event.providerEventRef}`;
        const invStatus =
          event.eventType === 'invoice.payment_failed'
            ? 'PAYMENT_FAILED'
            : event.eventType === 'charge.refunded'
              ? 'REFUNDED'
              : 'PAID';
        await tx.query(
          `INSERT INTO invoices (
            id, organization_id, subscription_id, provider, provider_invoice_ref,
            status, currency, amount_minor, period_start, period_end, receipt_url_redacted
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
          ON CONFLICT (provider_invoice_ref) DO UPDATE SET status = EXCLUDED.status`,
          [
            newUuid(),
            event.organizationId,
            currentSub.id,
            event.provider,
            invRef,
            invStatus,
            invoiceCurrency,
            invoiceAmountMinor,
            event.periodStart,
            event.periodEnd,
            `/app/${event.organizationId}/billing?invoice=${encodeURIComponent(invRef)}`,
          ],
        );
      }

      await tx.query(
        `INSERT INTO subscription_events (
          id, provider, provider_event_ref, organization_id, event_type,
          event_occurred_at, normalized_outcome, payload_redacted_json
        ) VALUES ($1,$2,$3,$4,$5,$6,'APPLIED',$7::jsonb)`,
        [
          newUuid(),
          event.provider,
          event.providerEventRef,
          event.organizationId,
          event.eventType,
          eventTime.toISOString(),
          JSON.stringify(event.redactedSummary),
        ],
      );

      await this.audit.recordBilling(
        {
          organizationId: event.organizationId,
          actorUserId: null,
          actorRole: 'billing_webhook',
          action: `webhook.${event.eventType}`,
          reason: `Verified provider webhook transitioned subscription to ${event.targetState}`,
          metadata: {
            providerEventRef: event.providerEventRef,
            previousState: currentSub.state,
            newState: event.targetState,
            planVersionId: targetPlanVersionId,
          },
        },
        tx,
      );

      return { accepted: true, duplicate: false, ignoredOutOfOrder: false, state: event.targetState };
    });
  }

  /**
   * Sandbox-only helper used by the hosted sandbox checkout simulator UI.
   * Signs an authentic HMAC-SHA256 webhook and submits it through processWebhook.
   */
  async completeSandboxCheckout(
    actor: AuthUser,
    organizationId: string,
    providerSessionRef: string,
    outcome: 'paid' | 'failed',
  ) {
    if ((process.env.BILLING_MODE ?? 'sandbox') !== 'sandbox') {
      throw new ForbiddenException('Sandbox checkout simulation is disabled outside sandbox mode.');
    }
    await this.auth.assertOrgRole(actor, organizationId, ['owner', 'billing_admin']);

    const chkRes = await this.db.query<{
      provider_session_ref: string;
      price_version_id: string;
      provider_customer_ref: string;
      amount_minor: string;
      currency: CurrencyCode;
      billing_interval: 'month' | 'year';
    }>(
      `SELECT c.provider_session_ref, c.price_version_id, b.provider_customer_ref,
              p.amount_minor, p.currency, p.billing_interval
       FROM billing_checkout_sessions c
       JOIN billing_accounts b ON b.organization_id = c.organization_id
       JOIN price_versions p ON p.id = c.price_version_id
       WHERE c.provider_session_ref = $1 AND c.organization_id = $2`,
      [providerSessionRef, organizationId],
    );
    const chk = chkRes.rows[0];
    if (!chk) {
      throw new NotFoundException('Checkout session not found for organization.');
    }

    const now = new Date();
    const periodMs = chk.billing_interval === 'year' ? 365 * 24 * 60 * 60_000 : 30 * 24 * 60 * 60_000;
    const payload = JSON.stringify({
      eventId: `evt_sandbox_${newUuid().replace(/-/g, '').slice(0, 16)}`,
      eventType: outcome === 'paid' ? 'checkout.completed' : 'invoice.payment_failed',
      eventOccurredAt: now.toISOString(),
      organizationId,
      providerCustomerRef: chk.provider_customer_ref,
      providerSubscriptionRef: `sub_sandbox_${organizationId.replace(/-/g, '').slice(0, 16)}`,
      providerSessionRef: chk.provider_session_ref,
      priceVersionId: chk.price_version_id,
      periodStart: now.toISOString(),
      periodEnd: new Date(now.getTime() + periodMs).toISOString(),
      invoiceRef: `inv_sandbox_${Date.now()}`,
      invoiceAmountMinor: Number(chk.amount_minor),
      invoiceCurrency: chk.currency,
    });
    const sig = this.sandboxAdapter.signTestWebhookPayload(payload);
    return this.processWebhook('sandbox_fake', payload, {
      'x-appsentinel-billing-signature': sig,
    });
  }

  async changePlan(
    actor: AuthUser,
    organizationId: string,
    input: { priceVersionId: string; confirmed: true; reason?: string },
  ) {
    const role = await this.auth.assertOrgRole(actor, organizationId, ['owner', 'billing_admin']);
    const priceRes = await this.db.query<{
      id: string;
      plan_version_id: string;
      currency: CurrencyCode;
      amount_minor: string;
      billing_interval: 'month' | 'year';
      plan_name: string;
    }>(
      `SELECT pr.id, pr.plan_version_id, pr.currency, pr.amount_minor, pr.billing_interval, pc.name AS plan_name
       FROM price_versions pr
       JOIN plan_versions pv ON pv.id = pr.plan_version_id
       JOIN plan_catalog pc ON pc.id = pv.plan_id
       WHERE pr.id = $1 AND pr.active = TRUE`,
      [input.priceVersionId],
    );
    const price = priceRes.rows[0];
    if (!price) throw new NotFoundException('Target price version not found.');

    const acctRes = await this.db.query<{ provider_customer_ref: string }>(
      'SELECT provider_customer_ref FROM billing_accounts WHERE organization_id = $1',
      [organizationId],
    );
    const now = new Date();
    const periodMs = price.billing_interval === 'year' ? 365 * 24 * 60 * 60_000 : 30 * 24 * 60 * 60_000;
    const isFree = Number(price.amount_minor) === 0;

    const payload = JSON.stringify({
      eventId: `evt_plan_change_${newUuid().replace(/-/g, '').slice(0, 14)}`,
      eventType: 'subscription.updated',
      eventOccurredAt: now.toISOString(),
      organizationId,
      providerCustomerRef: acctRes.rows[0]?.provider_customer_ref ?? '',
      providerSubscriptionRef: `sub_sandbox_${organizationId.replace(/-/g, '').slice(0, 16)}`,
      priceVersionId: price.id,
      targetState: isFree ? 'FREE' : 'ACTIVE',
      periodStart: now.toISOString(),
      periodEnd: new Date(now.getTime() + periodMs).toISOString(),
      invoiceAmountMinor: Number(price.amount_minor),
      invoiceCurrency: price.currency,
    });
    const sig = this.sandboxAdapter.signTestWebhookPayload(payload);
    const result = await this.processWebhook('sandbox_fake', payload, {
      'x-appsentinel-billing-signature': sig,
    });

    await this.audit.recordBilling({
      organizationId,
      actorUserId: actor.id,
      actorRole: role,
      action: 'plan_changed',
      reason: input.reason ?? `Confirmed plan switch to ${price.plan_name}`,
      metadata: { priceVersionId: price.id, amountMinor: Number(price.amount_minor) },
    });

    return { ...result, effectiveDate: now.toISOString(), planName: price.plan_name };
  }

  async cancelSubscription(
    actor: AuthUser,
    organizationId: string,
    input: { cancelAtPeriodEnd: boolean; confirmed: true; reason?: string },
  ) {
    const role = await this.auth.assertOrgRole(actor, organizationId, ['owner', 'billing_admin']);
    const entitlement = await this.getActiveEntitlement(organizationId);
    const acctRes = await this.db.query<{ provider_customer_ref: string }>(
      'SELECT provider_customer_ref FROM billing_accounts WHERE organization_id = $1',
      [organizationId],
    );
    const now = new Date();
    const payload = JSON.stringify({
      eventId: `evt_cancel_${newUuid().replace(/-/g, '').slice(0, 14)}`,
      eventType: input.cancelAtPeriodEnd ? 'subscription.updated' : 'subscription.cancelled',
      eventOccurredAt: now.toISOString(),
      organizationId,
      providerCustomerRef: acctRes.rows[0]?.provider_customer_ref ?? '',
      providerSubscriptionRef: `sub_sandbox_${organizationId.replace(/-/g, '').slice(0, 16)}`,
      targetState: input.cancelAtPeriodEnd ? 'CANCEL_AT_PERIOD_END' : 'CANCELLED',
      cancelAtPeriodEnd: input.cancelAtPeriodEnd,
      periodStart: entitlement.periodStart,
      periodEnd: entitlement.periodEnd,
    });
    const sig = this.sandboxAdapter.signTestWebhookPayload(payload);
    const res = await this.processWebhook('sandbox_fake', payload, {
      'x-appsentinel-billing-signature': sig,
    });

    await this.audit.recordBilling({
      organizationId,
      actorUserId: actor.id,
      actorRole: role,
      action: 'subscription_cancelled',
      reason: input.reason ?? (input.cancelAtPeriodEnd ? 'Scheduled cancellation at period end' : 'Immediate cancellation'),
      metadata: {
        cancelAtPeriodEnd: input.cancelAtPeriodEnd,
        effectiveDate: input.cancelAtPeriodEnd ? entitlement.periodEnd : now.toISOString(),
      },
    });

    return {
      ...res,
      effectiveDate: input.cancelAtPeriodEnd ? entitlement.periodEnd : now.toISOString(),
      retentionNotice:
        'Existing redacted reports remain accessible under your disclosed retention policy; artifacts are never silently deleted upon cancellation.',
    };
  }

  async createPortalSession(actor: AuthUser, organizationId: string) {
    await this.auth.assertOrgRole(actor, organizationId, ['owner', 'billing_admin']);
    const acctRes = await this.db.query<{ provider: string; provider_customer_ref: string }>(
      'SELECT provider, provider_customer_ref FROM billing_accounts WHERE organization_id = $1',
      [organizationId],
    );
    const acct = acctRes.rows[0];
    if (!acct) throw new NotFoundException('Billing account not found.');
    const adapter = this.getAdapter(acct.provider);
    return adapter.createCustomerPortalSession({
      organizationId,
      providerCustomerRef: acct.provider_customer_ref,
      returnUrl: `${process.env.DASHBOARD_ORIGIN ?? 'http://localhost:3000'}/app/${organizationId}/billing`,
    });
  }

  async listInvoices(actor: AuthUser, organizationId: string) {
    await this.auth.assertOrgRole(actor, organizationId, ['owner', 'billing_admin', 'viewer']);
    const res = await this.db.query<{
      id: string;
      provider: string;
      provider_invoice_ref: string;
      status: string;
      currency: CurrencyCode;
      amount_minor: string;
      period_start: Date | string;
      period_end: Date | string;
      receipt_url_redacted: string | null;
      issued_at: Date | string;
    }>('SELECT * FROM invoices WHERE organization_id = $1 ORDER BY issued_at DESC LIMIT 50', [organizationId]);

    return res.rows.map((r) => ({
      id: r.id,
      provider: r.provider,
      providerInvoiceRef: r.provider_invoice_ref,
      status: r.status,
      currency: r.currency,
      amountMinor: Number(r.amount_minor),
      periodStart: new Date(r.period_start).toISOString(),
      periodEnd: new Date(r.period_end).toISOString(),
      receiptUrl: r.receipt_url_redacted,
      issuedAt: new Date(r.issued_at).toISOString(),
    }));
  }

  async updateSpendingPolicy(
    actor: AuthUser,
    organizationId: string,
    input: UpdateSpendingPolicyInput,
  ): Promise<SpendingPolicyRecord> {
    const role = await this.auth.assertOrgRole(actor, organizationId, ['owner', 'billing_admin']);
    await this.db.withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO spending_policies (
          id, organization_id, hard_cap_enabled, allow_paid_overage, overage_cap_minor,
          currency, soft_alert_thresholds_json, max_static_scans_per_month,
          max_artifact_bytes_per_scan, updated_by_user_id, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,NOW())
        ON CONFLICT (organization_id) DO UPDATE SET
          hard_cap_enabled = EXCLUDED.hard_cap_enabled,
          allow_paid_overage = EXCLUDED.allow_paid_overage,
          overage_cap_minor = EXCLUDED.overage_cap_minor,
          currency = EXCLUDED.currency,
          soft_alert_thresholds_json = EXCLUDED.soft_alert_thresholds_json,
          max_static_scans_per_month = EXCLUDED.max_static_scans_per_month,
          max_artifact_bytes_per_scan = EXCLUDED.max_artifact_bytes_per_scan,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = NOW()`,
        [
          newUuid(),
          organizationId,
          input.hardCapEnabled,
          input.allowPaidOverage,
          input.allowPaidOverage ? input.overageCapMinor : 0,
          input.currency,
          JSON.stringify(input.softAlertThresholdsPct),
          input.maxStaticScansPerMonth ?? null,
          input.maxArtifactBytesPerScan ?? null,
          actor.id,
        ],
      );

      await this.audit.recordBilling(
        {
          organizationId,
          actorUserId: actor.id,
          actorRole: role,
          action: 'spending_policy_updated',
          reason: 'Updated organization spending caps and alert thresholds',
          metadata: { ...input },
        },
        tx,
      );
    });

    return this.getSpendingPolicy(organizationId);
  }

  async computeUsageSummaries(
    organizationId: string,
    entitlement: ActiveEntitlement,
    policy: SpendingPolicyRecord,
    executor?: DbExecutor,
  ): Promise<UsageMeterSummary[]> {
    const db = executor ?? this.db;
    const meters: UsageMeter[] = [
      'static_scans',
      'artifact_bytes',
      'device_minutes',
      'ai_inference_units',
      'telemetry_events',
      'storage_byte_days',
    ];

    const resEvents = await db.query<{ meter: UsageMeter; total: string }>(
      `SELECT meter, COALESCE(SUM(units), 0)::text AS total
       FROM usage_events
       WHERE organization_id = $1 AND created_at >= $2 AND created_at <= $3
       GROUP BY meter`,
      [organizationId, entitlement.periodStart, entitlement.periodEnd],
    );
    const consumedMap = new Map<UsageMeter, number>(
      resEvents.rows.map((r) => [r.meter, Number(r.total)]),
    );

    const resReserved = await db.query<{ meter: UsageMeter; total: string }>(
      `SELECT meter, COALESCE(SUM(reserved_units), 0)::text AS total
       FROM usage_reservations
       WHERE organization_id = $1 AND status = 'RESERVED' AND period_start >= $2
       GROUP BY meter`,
      [organizationId, entitlement.periodStart],
    );
    const reservedMap = new Map<UsageMeter, number>(
      resReserved.rows.map((r) => [r.meter, Number(r.total)]),
    );

    return meters.map((meter) => {
      const included = entitlement.quotas[meter] ?? 0;
      let hardCap = included;
      if (meter === 'static_scans' && policy.maxStaticScansPerMonth !== null) {
        hardCap = Math.min(included, policy.maxStaticScansPerMonth);
      }
      const consumed = consumedMap.get(meter) ?? 0;
      const reserved = reservedMap.get(meter) ?? 0;
      const used = consumed + reserved;
      const remaining = Math.max(0, hardCap - used);
      const utilizationPct = hardCap > 0 ? Math.min(100, Math.round((used / hardCap) * 1000) / 10) : 0;
      return {
        meter,
        included,
        consumed,
        reserved,
        remaining,
        utilizationPct,
        hardCap,
      };
    });
  }

  async preflightStaticScanEstimate(
    actor: AuthUser,
    organizationId: string,
    artifactSizeBytes: number,
  ): Promise<PreflightEstimate> {
    await this.auth.assertOrgRole(actor, organizationId);
    const entitlement = await this.getActiveEntitlement(organizationId);
    const policy = await this.getSpendingPolicy(organizationId);

    const entDenial = evaluateSubscriptionEntitlement({
      subscriptionState: entitlement.state,
      features: entitlement.features,
      requiredFeature: 'androidStaticAudit',
    });
    if (entDenial) {
      return {
        module: 'android_static_audit',
        estimatedMeters: { static_scans: 1, artifact_bytes: artifactSizeBytes },
        estimatedOverageMinor: 0,
        currency: policy.currency,
        allowed: false,
        denialCode: entDenial.code,
        denialReason: entDenial.message,
        uncertaintyNote: 'Actual settled units are recorded after isolated static worker execution.',
      };
    }

    const maxUpload = Math.min(
      entitlement.quotas.max_artifact_upload_bytes,
      policy.maxArtifactBytesPerScan ?? entitlement.quotas.max_artifact_upload_bytes,
    );
    if (artifactSizeBytes > maxUpload) {
      return {
        module: 'android_static_audit',
        estimatedMeters: { static_scans: 1, artifact_bytes: artifactSizeBytes },
        estimatedOverageMinor: 0,
        currency: policy.currency,
        allowed: false,
        denialCode: 'ARTIFACT_SIZE_CAP_EXCEEDED',
        denialReason: `Artifact size (${artifactSizeBytes} bytes) exceeds allowed per-scan cap (${maxUpload} bytes).`,
        uncertaintyNote: 'Increase spending policy per-scan limit or upgrade plan to scan larger packages.',
      };
    }

    const summaries = await this.computeUsageSummaries(organizationId, entitlement, policy);
    const scanSummary = summaries.find((s) => s.meter === 'static_scans')!;
    const byteSummary = summaries.find((s) => s.meter === 'artifact_bytes')!;

    if (scanSummary.remaining < 1) {
      return {
        module: 'android_static_audit',
        estimatedMeters: { static_scans: 1, artifact_bytes: artifactSizeBytes },
        estimatedOverageMinor: 0,
        currency: policy.currency,
        allowed: false,
        denialCode: 'QUOTA_EXCEEDED_STATIC_SCANS',
        denialReason: `Monthly static scan limit reached (${scanSummary.consumed} consumed + ${scanSummary.reserved} reserved of ${scanSummary.hardCap}).`,
        uncertaintyNote: 'No surprise overage is charged. Upgrade plan or wait for the next billing period.',
      };
    }

    if (byteSummary.remaining < artifactSizeBytes) {
      return {
        module: 'android_static_audit',
        estimatedMeters: { static_scans: 1, artifact_bytes: artifactSizeBytes },
        estimatedOverageMinor: 0,
        currency: policy.currency,
        allowed: false,
        denialCode: 'QUOTA_EXCEEDED_ARTIFACT_BYTES',
        denialReason: `Monthly artifact volume allowance reached (${byteSummary.remaining} bytes remaining).`,
        uncertaintyNote: 'No surprise overage is charged. Upgrade plan or wait for the next billing period.',
      };
    }

    return {
      module: 'android_static_audit',
      estimatedMeters: { static_scans: 1, artifact_bytes: artifactSizeBytes },
      estimatedOverageMinor: 0,
      currency: policy.currency,
      allowed: true,
      denialCode: null,
      denialReason: null,
      uncertaintyNote:
        'Reserves 1 static scan unit and measured artifact bytes atomically. Unused reservations are released if the run is cancelled or rejected in quarantine.',
    };
  }

  /**
   * Race-safe atomic quota & budget reservation (Section 26.4 & 26.7).
   */
  async reserveStaticScanUsage(params: {
    organizationId: string;
    artifactSizeBytes: number;
    idempotencyKey: string;
    resourceRef: string;
  }): Promise<{ reservationId: string; alreadyReserved: boolean }> {
    return this.db.withTransaction(async (tx) => {
      const existing = await tx.query<{ id: string }>(
        'SELECT id FROM usage_reservations WHERE idempotency_key = $1 AND organization_id = $2',
        [params.idempotencyKey, params.organizationId],
      );
      if (existing.rows[0]) {
        return { reservationId: existing.rows[0].id, alreadyReserved: true };
      }

      // Lock organization row inside transaction to prevent concurrent reservation races on PostgreSQL
      await tx.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [params.organizationId]);

      const entitlement = await this.getActiveEntitlement(params.organizationId, tx);
      const policy = await this.getSpendingPolicy(params.organizationId, tx);

      const entDenial = evaluateSubscriptionEntitlement({
        subscriptionState: entitlement.state,
        features: entitlement.features,
        requiredFeature: 'androidStaticAudit',
      });
      if (entDenial) {
        throw new ForbiddenException(entDenial);
      }

      const maxUpload = Math.min(
        entitlement.quotas.max_artifact_upload_bytes,
        policy.maxArtifactBytesPerScan ?? entitlement.quotas.max_artifact_upload_bytes,
      );
      if (params.artifactSizeBytes > maxUpload) {
        throw new ForbiddenException({
          dimension: 'usage_budget',
          code: 'ARTIFACT_SIZE_CAP_EXCEEDED',
          message: `Artifact size (${params.artifactSizeBytes} bytes) exceeds plan/policy cap (${maxUpload} bytes).`,
          recommendedAction: 'Upload a smaller authorized package or adjust plan/spending policy.',
        });
      }

      const summaries = await this.computeUsageSummaries(params.organizationId, entitlement, policy, tx);
      const scanSummary = summaries.find((s) => s.meter === 'static_scans')!;
      const byteSummary = summaries.find((s) => s.meter === 'artifact_bytes')!;

      if (scanSummary.remaining < 1) {
        throw new ForbiddenException({
          dimension: 'usage_budget',
          code: 'QUOTA_EXCEEDED_STATIC_SCANS',
          message: `Monthly static scan hard cap reached (${scanSummary.consumed} consumed, ${scanSummary.reserved} reserved, cap ${scanSummary.hardCap}).`,
          recommendedAction: 'Upgrade subscription plan, wait until next period, or cancel pending runs.',
        });
      }

      if (byteSummary.remaining < params.artifactSizeBytes) {
        throw new ForbiddenException({
          dimension: 'usage_budget',
          code: 'QUOTA_EXCEEDED_ARTIFACT_BYTES',
          message: `Monthly artifact byte cap reached (${byteSummary.remaining} bytes remaining).`,
          recommendedAction: 'Upgrade subscription plan or wait until next billing period.',
        });
      }

      const reservationId = newUuid();
      await tx.query(
        `INSERT INTO usage_reservations (
          id, organization_id, meter, period_start, period_end,
          reserved_units, settled_units, status, idempotency_key, resource_ref
        ) VALUES ($1,$2,'static_scans',$3,$4,1,0,'RESERVED',$5,$6)`,
        [
          reservationId,
          params.organizationId,
          entitlement.periodStart,
          entitlement.periodEnd,
          params.idempotencyKey,
          params.resourceRef,
        ],
      );

      await tx.query(
        `INSERT INTO usage_reservations (
          id, organization_id, meter, period_start, period_end,
          reserved_units, settled_units, status, idempotency_key, resource_ref
        ) VALUES ($1,$2,'artifact_bytes',$3,$4,$5,0,'RESERVED',$6,$7)`,
        [
          newUuid(),
          params.organizationId,
          entitlement.periodStart,
          entitlement.periodEnd,
          params.artifactSizeBytes,
          `${params.idempotencyKey}:bytes`,
          params.resourceRef,
        ],
      );

      // Evaluate threshold alerts (70%, 90%, 100%)
      const newUsed = scanSummary.consumed + scanSummary.reserved + 1;
      const pct = scanSummary.hardCap > 0 ? (newUsed / scanSummary.hardCap) * 100 : 100;
      for (const threshold of policy.softAlertThresholdsPct) {
        if (pct >= threshold) {
          await tx.query(
            `INSERT INTO usage_alerts (id, organization_id, meter, threshold_pct, period_start, message)
             VALUES ($1,$2,'static_scans',$3,$4,$5)
             ON CONFLICT (organization_id, meter, threshold_pct, period_start) DO NOTHING`,
            [
              newUuid(),
              params.organizationId,
              threshold,
              entitlement.periodStart,
              `Static scan usage reached ${Math.round(pct)}% (${newUsed}/${scanSummary.hardCap}) of current period hard cap.`,
            ],
          );
        }
      }

      return { reservationId, alreadyReserved: false };
    });
  }

  /**
   * Idempotent settlement after worker finishes.
   */
  async settleStaticScanUsage(params: {
    organizationId: string;
    idempotencyKey: string;
    actualBytes: number;
    durationMs: number;
  }): Promise<void> {
    await this.db.withTransaction(async (tx) => {
      const resScan = await tx.query<{ id: string; status: string }>(
        'SELECT id, status FROM usage_reservations WHERE idempotency_key = $1 AND organization_id = $2 FOR UPDATE',
        [params.idempotencyKey, params.organizationId],
      );
      const scanRow = resScan.rows[0];
      if (!scanRow || scanRow.status !== 'RESERVED') return;

      await tx.query(
        `UPDATE usage_reservations SET status = 'SETTLED', settled_units = reserved_units, updated_at = NOW()
         WHERE id = $1`,
        [scanRow.id],
      );

      // Internal estimated worker cost (e.g., ~250 paise = ₹2.50 estimated compute+storage per static scan)
      await tx.query(
        `INSERT INTO usage_events (
          id, organization_id, reservation_id, meter, units, unit_cost_estimate_minor,
          idempotency_key, source_service, metadata_json
        ) VALUES ($1,$2,$3,'static_scans',1,250,$4,'static_worker',$5::jsonb)
        ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          newUuid(),
          params.organizationId,
          scanRow.id,
          `settle:${params.idempotencyKey}:scans`,
          JSON.stringify({ durationMs: params.durationMs }),
        ],
      );

      const bytesKey = `${params.idempotencyKey}:bytes`;
      const resBytes = await tx.query<{ id: string; status: string }>(
        'SELECT id, status FROM usage_reservations WHERE idempotency_key = $1 AND organization_id = $2 FOR UPDATE',
        [bytesKey, params.organizationId],
      );
      if (resBytes.rows[0] && resBytes.rows[0].status === 'RESERVED') {
        await tx.query(
          `UPDATE usage_reservations SET status = 'SETTLED', settled_units = $1, updated_at = NOW()
           WHERE id = $2`,
          [params.actualBytes, resBytes.rows[0].id],
        );
        await tx.query(
          `INSERT INTO usage_events (
            id, organization_id, reservation_id, meter, units, unit_cost_estimate_minor,
            idempotency_key, source_service, metadata_json
          ) VALUES ($1,$2,$3,'artifact_bytes',$4,0,$5,'static_worker','{}'::jsonb)
          ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            newUuid(),
            params.organizationId,
            resBytes.rows[0].id,
            params.actualBytes,
            `settle:${params.idempotencyKey}:bytes`,
          ],
        );
      }
    });
  }

  /**
   * Idempotent release of unused reservation when run is cancelled, fails before completion, or rejected.
   */
  async releaseStaticScanUsage(organizationId: string, idempotencyKey: string): Promise<void> {
    await this.db.withTransaction(async (tx) => {
      await tx.query(
        `UPDATE usage_reservations
         SET status = 'RELEASED', settled_units = 0, updated_at = NOW()
         WHERE organization_id = $1 AND idempotency_key IN ($2, $3) AND status = 'RESERVED'`,
        [organizationId, idempotencyKey, `${idempotencyKey}:bytes`],
      );
    });
  }

  async reconcileSandboxSubscriptions(actorUserId: string | null) {
    const jobId = newUuid();
    const subs = await this.db.query<{
      id: string;
      organization_id: string;
      provider: string;
      provider_subscription_ref: string | null;
      state: SubscriptionState;
    }>("SELECT id, organization_id, provider, provider_subscription_ref, state FROM subscriptions WHERE provider_subscription_ref IS NOT NULL");

    let checked = 0;
    let discrepancies = 0;
    const notes: Array<Record<string, unknown>> = [];

    for (const sub of subs.rows) {
      checked += 1;
      const adapter = this.adapters.get(sub.provider);
      if (!adapter || !sub.provider_subscription_ref) continue;
      const remote = await adapter.fetchSubscription(sub.provider_subscription_ref);
      if (remote && remote.state !== sub.state) {
        discrepancies += 1;
        notes.push({
          organizationId: sub.organization_id,
          localState: sub.state,
          providerState: remote.state,
          reconciled: true,
        });
        await this.db.query('UPDATE subscriptions SET state = $1, updated_at = NOW() WHERE id = $2', [
          remote.state,
          sub.id,
        ]);
      }
    }

    await this.db.query(
      `INSERT INTO reconciliation_jobs (
        id, triggered_by_user_id, provider, status, checked_count, discrepancy_count, summary_json, completed_at
      ) VALUES ($1,$2,'sandbox_fake','COMPLETED',$3,$4,$5::jsonb,NOW())`,
      [jobId, actorUserId, checked, discrepancies, JSON.stringify({ notes })],
    );

    return { jobId, status: 'COMPLETED', checkedCount: checked, discrepancyCount: discrepancies, notes };
  }
}
