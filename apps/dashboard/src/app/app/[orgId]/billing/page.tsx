'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import type { PlanCatalogItem } from '@appsentinel/contracts';
import { AppShell } from '@/components/AppShell';
import { StatusChip } from '@/components/StatusChip';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { apiFetch, ApiClientError, formatBytes, formatDateTime, formatMoneyMinor } from '@/lib/api';

interface BillingStatus {
  billingMode: string;
  subscription: {
    id: string;
    planTier: string;
    planName: string;
    state: string;
    provider: string;
    priceVersionId: string | null;
    amountMinor: number;
    currency: 'INR' | 'USD';
    interval: string;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    cancelAtPeriodEnd: boolean;
    graceEndsAt: string | null;
  };
  spendingPolicy: {
    hardCapEnabled: boolean;
    allowPaidOverage: boolean;
    overageCapMinor: number;
    currency: 'INR' | 'USD';
    softAlertThresholdsPct: number[];
    maxStaticScansPerMonth: number | null;
    maxArtifactBytesPerScan: number | null;
  };
  usage: Array<{
    meter: string;
    included: number;
    consumed: number;
    reserved: number;
    remaining: number;
    utilizationPct: number;
    hardCap: number;
  }>;
  alerts: Array<{ id: string; meter: string; thresholdPct: number; message: string; createdAt: string }>;
  pendingCheckout: { providerSessionRef: string; priceVersionId: string; status: string; expiresAt: string } | null;
}

interface InvoiceRow {
  id: string;
  providerInvoiceRef: string;
  status: string;
  currency: 'INR' | 'USD';
  amountMinor: number;
  periodStart: string;
  periodEnd: string;
  issuedAt: string;
}

export default function OrgBillingPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const router = useRouter();
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [plans, setPlans] = useState<PlanCatalogItem[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Spending policy form state
  const [hardCap, setHardCap] = useState(true);
  const [maxScansOverride, setMaxScansOverride] = useState('');

  // Confirmation dialogs
  const [cancelOpen, setCancelOpen] = useState(false);
  const [selectedCheckoutPrice, setSelectedCheckoutPrice] = useState<{
    priceId: string;
    label: string;
    amountMinor: number;
    currency: 'INR' | 'USD';
    interval: string;
  } | null>(null);

  async function loadAll() {
    setError(null);
    try {
      const [st, cat, inv] = await Promise.all([
        apiFetch<BillingStatus>(`/v1/organizations/${orgId}/billing/status`),
        apiFetch<{ plans: PlanCatalogItem[] }>('/v1/plans'),
        apiFetch<InvoiceRow[]>(`/v1/organizations/${orgId}/billing/invoices`),
      ]);
      setStatus(st);
      setPlans(cat.plans);
      setInvoices(inv);
      setHardCap(st.spendingPolicy.hardCapEnabled);
      setMaxScansOverride(
        st.spendingPolicy.maxStaticScansPerMonth !== null
          ? String(st.spendingPolicy.maxStaticScansPerMonth)
          : '',
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load billing data.');
    }
  }

  useEffect(() => {
    void loadAll();
  }, [orgId]);

  async function handleStartSandboxCheckout() {
    if (!selectedCheckoutPrice) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ hostedCheckoutUrl: string }>(
        `/v1/organizations/${orgId}/billing/checkout-session`,
        {
          method: 'POST',
          body: JSON.stringify({
            priceVersionId: selectedCheckoutPrice.priceId,
            provider: 'sandbox_fake',
            acceptedTerms: true,
          }),
        },
      );
      setSelectedCheckoutPrice(null);
      const url = new URL(res.hostedCheckoutUrl);
      router.push(`${url.pathname}${url.search}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Checkout initiation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSpendingPolicy(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/v1/organizations/${orgId}/spending-policy`, {
        method: 'PUT',
        body: JSON.stringify({
          hardCapEnabled: hardCap,
          allowPaidOverage: false,
          overageCapMinor: 0,
          currency: status?.subscription.currency ?? 'INR',
          softAlertThresholdsPct: [70, 90, 100],
          maxStaticScansPerMonth: maxScansOverride.trim() ? Number(maxScansOverride) : null,
        }),
      });
      setNotice('Organization spending caps updated and recorded in billing audit log.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Could not update spending policy.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmCancel() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ effectiveDate: string; retentionNotice: string }>(
        `/v1/organizations/${orgId}/billing/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({
            cancelAtPeriodEnd: true,
            confirmed: true,
            reason: 'Owner scheduled cancellation at period end from Billing UI.',
          }),
        },
      );
      setCancelOpen(false);
      setNotice(`Scheduled cancellation effective ${formatDateTime(res.effectiveDate)}. ${res.retentionNotice}`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Cancellation failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell orgId={orgId} pageTitle="Billing, Usage & Spending Policy">
      <div className="stack" style={{ gap: 20 }}>
        <div className="row-between">
          <div>
            <h1>Subscription, Usage &amp; Spending Controls</h1>
            <p className="small muted" style={{ margin: '4px 0 0' }}>
              Organization-wide entitlements enforced server-side. Hard caps prevent surprise overages.
            </p>
          </div>
          <span className="chip chip-warning">SANDBOX TEST MODE — NO REAL CHARGES</span>
        </div>

        {error && (
          <div role="alert" className="banner banner-danger">
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div role="status" className="banner banner-success">
            <span>{notice}</span>
          </div>
        )}

        {status?.pendingCheckout && (
          <div className="banner banner-info">
            <span>
              Checkout session <code className="mono">{status.pendingCheckout.providerSessionRef}</code> is currently{' '}
              <strong>PENDING</strong>. Paid entitlements activate only after a verified provider webhook is received.
            </span>
          </div>
        )}

        {status && (
          <div className="two-col">
            <section className="card stack">
              <div className="row-between">
                <div>
                  <div className="xs muted">Active Subscription</div>
                  <h2 style={{ fontSize: '1.3rem', marginTop: 2 }}>{status.subscription.planName}</h2>
                </div>
                <StatusChip value={status.subscription.state} />
              </div>

              <div className="grid-2 small">
                <div>
                  <div className="xs muted">Current Amount</div>
                  <strong className="tabular">
                    {formatMoneyMinor(status.subscription.amountMinor, status.subscription.currency)} /{' '}
                    {status.subscription.interval}
                  </strong>
                </div>
                <div>
                  <div className="xs muted">Billing Period Ends</div>
                  <strong>{formatDateTime(status.subscription.currentPeriodEnd)}</strong>
                </div>
              </div>

              {status.subscription.cancelAtPeriodEnd && (
                <div className="banner banner-warning small">
                  <span>
                    Cancellation scheduled for {formatDateTime(status.subscription.currentPeriodEnd)}. Access remains
                    active until period end.
                  </span>
                </div>
              )}

              <div className="row">
                {status.subscription.planTier !== 'free' && !status.subscription.cancelAtPeriodEnd && (
                  <button type="button" className="btn btn-sm" onClick={() => setCancelOpen(true)}>
                    Schedule Cancellation
                  </button>
                )}
              </div>
            </section>

            <section className="card stack">
              <h2>Spending Policy (Hard Cap Default)</h2>
              <form onSubmit={handleSaveSpendingPolicy} className="stack" style={{ gap: 12 }}>
                <label className="row small" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={hardCap}
                    onChange={(e) => setHardCap(e.target.checked)}
                  />
                  <span>Enforce hard monthly quota cap (paid overage disabled by default)</span>
                </label>

                <div className="field">
                  <label htmlFor="cap-scans">Optional tighter monthly static scan cap (org budget)</label>
                  <span id="cap-hint" className="field-hint">
                    Leave blank to use full included plan allowance. Cannot exceed plan tier cap.
                  </span>
                  <input
                    id="cap-scans"
                    type="number"
                    min={1}
                    max={1000}
                    className="input mono"
                    aria-describedby="cap-hint"
                    value={maxScansOverride}
                    onChange={(e) => setMaxScansOverride(e.target.value)}
                    placeholder="e.g. 10"
                  />
                </div>

                <div>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                    Save Spending Cap
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}

        {/* Usage Meters */}
        {status && (
          <section className="card stack" aria-labelledby="usage-heading">
            <h2 id="usage-heading">Current Period Usage &amp; Reservations</h2>
            <div className="grid-2">
              {status.usage
                .filter((u) => u.meter === 'static_scans' || u.meter === 'artifact_bytes')
                .map((u) => {
                  const isBytes = u.meter === 'artifact_bytes';
                  const fmt = (n: number) => (isBytes ? formatBytes(n) : String(n));
                  const barClass =
                    u.utilizationPct >= 100
                      ? 'meter-fill meter-fill-danger'
                      : u.utilizationPct >= 70
                        ? 'meter-fill meter-fill-warn'
                        : 'meter-fill';
                  return (
                    <div key={u.meter} className="card-elevated stack" style={{ gap: 8 }}>
                      <div className="row-between">
                        <strong className="mono small">{u.meter}</strong>
                        <span className="tabular small">
                          <strong>{fmt(u.consumed)}</strong> consumed · {fmt(u.reserved)} reserved /{' '}
                          <strong>{fmt(u.hardCap)}</strong> cap
                        </span>
                      </div>
                      <div
                        className="meter-track"
                        role="progressbar"
                        aria-valuenow={Math.round(u.utilizationPct)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${u.meter} utilization`}
                      >
                        <div className={barClass} style={{ width: `${Math.min(100, u.utilizationPct)}%` }} />
                      </div>
                      <div className="xs muted tabular">
                        Remaining allowance: {fmt(u.remaining)} ({u.utilizationPct}% used)
                      </div>
                    </div>
                  );
                })}
            </div>

            {status.alerts.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                <h3 className="small">Threshold Alerts</h3>
                {status.alerts.map((a) => (
                  <div key={a.id} className="banner banner-warning small">
                    <span>
                      <strong>{a.thresholdPct}% threshold:</strong> {a.message} ({formatDateTime(a.createdAt)})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Sandbox Plan Upgrades */}
        <section className="card stack" aria-labelledby="upgrade-heading">
          <h2 id="upgrade-heading">Test-Mode Plan Upgrades (Signed Webhook Flow)</h2>
          <div className="grid-3">
            {plans
              .filter((p) => p.tier === 'developer' || p.tier === 'team')
              .map((p) => {
                const inrMonthly = p.prices.find((pr) => pr.currency === 'INR' && pr.interval === 'month');
                if (!inrMonthly) return null;
                const isCurrent = status?.subscription.planTier === p.tier && status.subscription.state === 'ACTIVE';
                return (
                  <article key={p.planId} className="card-elevated stack" style={{ gap: 10 }}>
                    <div className="row-between">
                      <strong>{p.name}</strong>
                      {isCurrent && <StatusChip value="ACTIVE" label="Current" />}
                    </div>
                    <div className="tabular" style={{ fontSize: '1.3rem', fontWeight: 800 }}>
                      {formatMoneyMinor(inrMonthly.amountMinor, inrMonthly.currency)}
                      <span className="xs muted"> / month (sandbox)</span>
                    </div>
                    <div className="xs muted">
                      Includes {p.quotas.static_scans} static scans/mo · {p.quotas.max_projects} projects · CI gate
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={isCurrent || busy}
                      onClick={() =>
                        setSelectedCheckoutPrice({
                          priceId: inrMonthly.id,
                          label: p.name,
                          amountMinor: inrMonthly.amountMinor,
                          currency: inrMonthly.currency,
                          interval: inrMonthly.interval,
                        })
                      }
                    >
                      {isCurrent ? 'Active Plan' : 'Launch Sandbox Checkout'}
                    </button>
                  </article>
                );
              })}
          </div>
        </section>

        {/* Invoices */}
        <section className="card stack">
          <h2>Invoice &amp; Receipt History</h2>
          {invoices.length === 0 ? (
            <p className="small muted">No paid invoices recorded for this organization yet.</p>
          ) : (
            <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="inv-cap">
              <table className="data-table stack-mobile">
                <caption id="inv-cap">Verified billing invoices</caption>
                <thead>
                  <tr>
                    <th scope="col">Invoice Ref</th>
                    <th scope="col">Status</th>
                    <th scope="col">Amount</th>
                    <th scope="col">Issued</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <th scope="row" className="mono">
                        {inv.providerInvoiceRef}
                      </th>
                      <td data-label="Status">
                        <StatusChip value={inv.status} />
                      </td>
                      <td data-label="Amount" className="tabular">
                        {formatMoneyMinor(inv.amountMinor, inv.currency)}
                      </td>
                      <td data-label="Issued" className="small muted">
                        {formatDateTime(inv.issuedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Native <dialog> Checkout Summary Confirmation */}
        <ConfirmDialog
          open={Boolean(selectedCheckoutPrice)}
          title="Review Sandbox Checkout Summary"
          confirmLabel="Continue to Sandbox Checkout"
          busy={busy}
          onConfirm={handleStartSandboxCheckout}
          onClose={() => setSelectedCheckoutPrice(null)}
        >
          {selectedCheckoutPrice && (
            <div className="stack small">
              <div>
                <strong>Plan:</strong> {selectedCheckoutPrice.label}
              </div>
              <div>
                <strong>Test renewal amount:</strong>{' '}
                <strong className="tabular">
                  {formatMoneyMinor(selectedCheckoutPrice.amountMinor, selectedCheckoutPrice.currency)} /{' '}
                  {selectedCheckoutPrice.interval}
                </strong>
              </div>
              <p className="muted" style={{ margin: 0 }}>
                Sandbox mode only: no real money is collected. Paid entitlements activate only after the signed provider
                webhook is verified by the backend. You may schedule cancellation at any time.
              </p>
            </div>
          )}
        </ConfirmDialog>

        {/* Native <dialog> Cancel Subscription Confirmation */}
        <ConfirmDialog
          open={cancelOpen}
          title="Schedule Subscription Cancellation"
          confirmLabel="Confirm Cancellation at Period End"
          confirmVariant="danger"
          busy={busy}
          onConfirm={handleConfirmCancel}
          onClose={() => setCancelOpen(false)}
        >
          <p className="small muted" style={{ margin: 0 }}>
            Your subscription will remain active until{' '}
            <strong>{formatDateTime(status?.subscription.currentPeriodEnd)}</strong>. Existing redacted findings and
            reports remain accessible under your retention policy; no artifacts are deleted upon cancellation.
          </p>
        </ConfirmDialog>
      </div>
    </AppShell>
  );
}
