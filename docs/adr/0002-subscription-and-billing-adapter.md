# ADR-0002: Provider-Agnostic Subscription Adapter & Atomic Usage Ledger

- **Status:** Accepted (P0-A)
- **Date:** 2026-12-29

## Context
Section 26 mandates building paid subscription lifecycle, server-side entitlements, and spending limits before enabling resource-consuming scan features, without hardcoding or activating a live payment provider prior to merchant/legal/tax review.

## Decision
1. **Single Provider Adapter Interface (`BillingProviderAdapter`)**: Supports `createCheckoutSession`, `verifyWebhookAndNormalize`, `fetchSubscription`, `createCustomerPortalSession`, `requestPlanChange`, `requestCancellation`, and `reconcileState`.
2. **Deterministic Sandbox Adapter First (`SandboxFakeBillingAdapter`)**: Generates realistic checkout sessions and HMAC-SHA256 signed webhook payloads strictly in `BILLING_MODE=sandbox`. Separate Stripe/Razorpay adapters remain disabled until verified test keys are supplied and official webhook payloads are validated.
3. **Webhook-Authoritative Activation**: Browser checkout return transitions the UI to `CHECKOUT_PENDING` / processing only. Entitlements change exclusively inside a database transaction triggered by signature-verified, deduplicated webhook processing or audited reconciliation.
4. **Integer Minor Currency Units & Immutable Price Versions**: All monetary values use integer minor units (e.g., `149900` = ₹1,499.00 INR) referencing immutable `price_versions`.
5. **Two-Phase Atomic Usage Ledger**:
   - Phase 1 (Preflight + Reserve): Transactional check of plan entitlement + remaining quota + hard spending cap, inserting an idempotent `usage_reservations` row before work starts.
   - Phase 2 (Settle / Release): Trusted worker completion settles measured units into immutable `usage_events` and releases any unused reservation; cancellation/error releases reserved units idempotently according to plan policy.

## Consequences
- Prevents client price tampering, double-charging on retries, and concurrent quota overruns.
- Switching between Stripe, Razorpay, or another regional provider affects only the adapter implementation.
