import type { CurrencyCode, SubscriptionState } from '@appsentinel/contracts';
import { signHmacSha256, verifyHmacSha256 } from '../common/crypto.js';
import { randomBytes } from 'node:crypto';

export interface ProviderCheckoutRequest {
  organizationId: string;
  providerCustomerRef: string;
  priceVersionId: string;
  providerPriceRef: string;
  amountMinor: number;
  currency: CurrencyCode;
  interval: 'month' | 'year';
  idempotencyKey: string;
  returnUrl: string;
}

export interface ProviderCheckoutResponse {
  provider: string;
  providerSessionRef: string;
  hostedCheckoutUrl: string;
  expiresAt: string;
  mode: 'sandbox';
}

export interface NormalizedWebhookEvent {
  provider: string;
  providerEventRef: string;
  eventType:
    | 'checkout.completed'
    | 'invoice.paid'
    | 'invoice.payment_failed'
    | 'subscription.updated'
    | 'subscription.cancelled'
    | 'charge.refunded';
  eventOccurredAt: string;
  organizationId: string;
  providerCustomerRef: string;
  providerSubscriptionRef: string;
  providerSessionRef?: string;
  priceVersionId?: string;
  targetState: SubscriptionState;
  cancelAtPeriodEnd?: boolean;
  periodStart: string;
  periodEnd: string;
  invoiceRef?: string;
  invoiceAmountMinor?: number;
  invoiceCurrency?: CurrencyCode;
  redactedSummary: Record<string, unknown>;
}

export interface ProviderSubscriptionSnapshot {
  providerSubscriptionRef: string;
  organizationId: string;
  state: SubscriptionState;
  priceVersionId: string | null;
  cancelAtPeriodEnd: boolean;
  periodStart: string;
  periodEnd: string;
}

export interface BillingProviderAdapter {
  readonly providerId: string;
  readonly mode: 'sandbox';
  createCheckoutSession(req: ProviderCheckoutRequest): Promise<ProviderCheckoutResponse>;
  verifyWebhookAndNormalize(rawBody: string, headers: Record<string, string | undefined>): NormalizedWebhookEvent;
  createCustomerPortalSession(params: { organizationId: string; providerCustomerRef: string; returnUrl: string }): Promise<{
    portalUrl: string;
    expiresAt: string;
  }>;
  fetchSubscription(providerSubscriptionRef: string): Promise<ProviderSubscriptionSnapshot | null>;
}

/**
 * Deterministic sandbox billing adapter (Section 26.7).
 * Uses real HMAC-SHA256 webhook signatures, strictly rejects invalid signatures,
 * never collects raw card credentials, and never processes real money.
 */
export class SandboxFakeBillingAdapter implements BillingProviderAdapter {
  public readonly providerId = 'sandbox_fake';
  public readonly mode = 'sandbox' as const;
  private readonly webhookSecret: string;
  private readonly dashboardOrigin: string;
  private readonly authoritativeStore = new Map<string, ProviderSubscriptionSnapshot>();

  constructor(webhookSecret?: string, dashboardOrigin?: string) {
    this.webhookSecret =
      webhookSecret ??
      process.env.BILLING_WEBHOOK_SECRET_SANDBOX ??
      'whsec_sandbox_local_dev_only_do_not_use_in_prod';
    this.dashboardOrigin = dashboardOrigin ?? process.env.DASHBOARD_ORIGIN ?? 'http://localhost:3000';
  }

  signTestWebhookPayload(rawBody: string): string {
    return signHmacSha256(rawBody, this.webhookSecret);
  }

  recordAuthoritativeState(snapshot: ProviderSubscriptionSnapshot): void {
    this.authoritativeStore.set(snapshot.providerSubscriptionRef, snapshot);
  }

  async createCheckoutSession(req: ProviderCheckoutRequest): Promise<ProviderCheckoutResponse> {
    const sessionRef = `cs_sandbox_${randomBytes(12).toString('hex')}`;
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const hostedCheckoutUrl = `${this.dashboardOrigin}/sandbox-checkout?session=${encodeURIComponent(
      sessionRef,
    )}&org=${encodeURIComponent(req.organizationId)}&price=${encodeURIComponent(req.priceVersionId)}`;
    return {
      provider: this.providerId,
      providerSessionRef: sessionRef,
      hostedCheckoutUrl,
      expiresAt,
      mode: 'sandbox',
    };
  }

  verifyWebhookAndNormalize(
    rawBody: string,
    headers: Record<string, string | undefined>,
  ): NormalizedWebhookEvent {
    const sig = headers['x-appsentinel-billing-signature'] ?? headers['x-webhook-signature'] ?? '';
    if (!verifyHmacSha256(rawBody, sig, this.webhookSecret)) {
      throw new Error('INVALID_WEBHOOK_SIGNATURE');
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw new Error('MALFORMED_WEBHOOK_JSON');
    }

    const eventId = String(parsed.eventId ?? '');
    const eventType = String(parsed.eventType ?? '') as NormalizedWebhookEvent['eventType'];
    const organizationId = String(parsed.organizationId ?? '');
    const providerCustomerRef = String(parsed.providerCustomerRef ?? '');
    const providerSubscriptionRef = String(parsed.providerSubscriptionRef ?? '');
    const eventOccurredAt = String(parsed.eventOccurredAt ?? new Date().toISOString());

    if (!eventId || !eventType || !organizationId || !providerSubscriptionRef) {
      throw new Error('INCOMPLETE_WEBHOOK_PAYLOAD');
    }

    const now = new Date(eventOccurredAt);
    const defaultEnd = new Date(now.getTime() + 30 * 24 * 60 * 60_000).toISOString();
    const periodStart = String(parsed.periodStart ?? now.toISOString());
    const periodEnd = String(parsed.periodEnd ?? defaultEnd);

    const stateMap: Record<NormalizedWebhookEvent['eventType'], SubscriptionState> = {
      'checkout.completed': 'ACTIVE',
      'invoice.paid': 'ACTIVE',
      'invoice.payment_failed': 'PAST_DUE',
      'subscription.updated': (String(parsed.targetState ?? 'ACTIVE') as SubscriptionState),
      'subscription.cancelled': 'CANCELLED',
      'charge.refunded': 'EXPIRED',
    };

    const targetState = stateMap[eventType];
    if (!targetState) {
      throw new Error(`UNSUPPORTED_WEBHOOK_EVENT_TYPE:${eventType}`);
    }

    const normalized: NormalizedWebhookEvent = {
      provider: this.providerId,
      providerEventRef: eventId,
      eventType,
      eventOccurredAt,
      organizationId,
      providerCustomerRef,
      providerSubscriptionRef,
      providerSessionRef: parsed.providerSessionRef ? String(parsed.providerSessionRef) : undefined,
      priceVersionId: parsed.priceVersionId ? String(parsed.priceVersionId) : undefined,
      targetState,
      cancelAtPeriodEnd: Boolean(parsed.cancelAtPeriodEnd ?? false),
      periodStart,
      periodEnd,
      invoiceRef: parsed.invoiceRef ? String(parsed.invoiceRef) : undefined,
      invoiceAmountMinor:
        typeof parsed.invoiceAmountMinor === 'number' ? Math.max(0, Math.floor(parsed.invoiceAmountMinor)) : undefined,
      invoiceCurrency: (parsed.invoiceCurrency as CurrencyCode | undefined) ?? 'INR',
      redactedSummary: {
        eventType,
        targetState,
        providerSubscriptionRef,
        invoiceRef: parsed.invoiceRef ?? null,
      },
    };

    this.recordAuthoritativeState({
      providerSubscriptionRef,
      organizationId,
      state: targetState,
      priceVersionId: normalized.priceVersionId ?? null,
      cancelAtPeriodEnd: Boolean(normalized.cancelAtPeriodEnd),
      periodStart,
      periodEnd,
    });

    return normalized;
  }

  async createCustomerPortalSession(params: {
    organizationId: string;
    providerCustomerRef: string;
    returnUrl: string;
  }): Promise<{ portalUrl: string; expiresAt: string }> {
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
    return {
      portalUrl: `${this.dashboardOrigin}/app/${params.organizationId}/billing?portal=sandbox_verified`,
      expiresAt,
    };
  }

  async fetchSubscription(providerSubscriptionRef: string): Promise<ProviderSubscriptionSnapshot | null> {
    return this.authoritativeStore.get(providerSubscriptionRef) ?? null;
  }
}

/**
 * Placeholder adapter factory for future Stripe/Razorpay official test-mode credentials.
 * Refuses to run unless official test credentials are explicitly provisioned in vault/env.
 */
export class UnconfiguredSandboxAdapter implements BillingProviderAdapter {
  public readonly mode = 'sandbox' as const;
  constructor(public readonly providerId: 'stripe_sandbox' | 'razorpay_sandbox') {}

  async createCheckoutSession(): Promise<ProviderCheckoutResponse> {
    throw new Error(
      `PROVIDER_NOT_CONFIGURED:${this.providerId} requires verified official test credentials and merchant docs validation before activation.`,
    );
  }

  verifyWebhookAndNormalize(): NormalizedWebhookEvent {
    throw new Error(`PROVIDER_NOT_CONFIGURED:${this.providerId}`);
  }

  async createCustomerPortalSession(): Promise<{ portalUrl: string; expiresAt: string }> {
    throw new Error(`PROVIDER_NOT_CONFIGURED:${this.providerId}`);
  }

  async fetchSubscription(): Promise<ProviderSubscriptionSnapshot | null> {
    return null;
  }
}
