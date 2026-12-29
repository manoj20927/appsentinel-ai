'use client';

import React, { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { PublicHeader } from '@/components/PublicHeader';
import { apiFetch, ApiClientError } from '@/lib/api';

function SandboxCheckoutInner() {
  const params = useSearchParams();
  const router = useRouter();
  const sessionRef = params.get('session') ?? '';
  const orgId = params.get('org') ?? '';
  const priceId = params.get('price') ?? '';

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function triggerOutcome(outcome: 'paid' | 'failed') {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ state: string; duplicate: boolean }>(
        `/v1/organizations/${orgId}/billing/sandbox-complete`,
        {
          method: 'POST',
          body: JSON.stringify({ providerSessionRef: sessionRef, outcome }),
        },
      );
      setStatusMsg(
        `Signed HMAC-SHA256 webhook verified by API. Subscription state is now ${res.state}. Redirecting to Billing…`,
      );
      setTimeout(() => {
        router.push(`/app/${orgId}/billing`);
      }, 900);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Webhook simulation failed.');
      setBusy(false);
    }
  }

  return (
    <main id="main-content" className="public-main" tabIndex={-1} style={{ maxWidth: 600 }}>
      <div className="card stack">
        <div className="row">
          <span className="chip chip-warning">SANDBOX HOSTED CHECKOUT SIMULATOR</span>
        </div>
        <h1>Complete Test-Mode Subscription Checkout</h1>
        <p className="small muted" style={{ margin: 0 }}>
          This page simulates an external provider-hosted checkout. AppSentinel AI never collects raw card or UPI
          credentials in application forms. Returning to the dashboard without a signed webhook leaves your subscription
          unactivated (<code className="mono">CHECKOUT_PENDING</code>).
        </p>

        <div className="card-elevated stack small" style={{ gap: 6 }}>
          <div>
            <strong>Session Reference:</strong> <code className="mono">{sessionRef || 'missing'}</code>
          </div>
          <div>
            <strong>Price Version:</strong> <code className="mono">{priceId || 'missing'}</code>
          </div>
          <div>
            <strong>Organization:</strong> <code className="mono">{orgId || 'missing'}</code>
          </div>
        </div>

        {statusMsg && (
          <div role="status" className="banner banner-success">
            <span>{statusMsg}</span>
          </div>
        )}
        {error && (
          <div role="alert" className="banner banner-danger">
            <span>{error}</span>
          </div>
        )}

        <div className="stack" style={{ gap: 10 }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !sessionRef || !orgId}
            onClick={() => triggerOutcome('paid')}
          >
            Approve Test Payment (Send Signed checkout.completed Webhook)
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy || !sessionRef || !orgId}
            onClick={() => triggerOutcome('failed')}
          >
            Simulate Payment Failure (Send Signed invoice.payment_failed Webhook)
          </button>
          <Link href={orgId ? `/app/${orgId}/billing` : '/'} className="btn btn-ghost">
            Return to Billing Without Completing Payment (Stays Pending)
          </Link>
        </div>
      </div>
    </main>
  );
}

export default function SandboxCheckoutPage() {
  return (
    <>
      <PublicHeader />
      <Suspense fallback={<main className="public-main">Loading sandbox checkout…</main>}>
        <SandboxCheckoutInner />
      </Suspense>
    </>
  );
}
