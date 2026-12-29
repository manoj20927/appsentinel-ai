'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Clock } from 'lucide-react';
import type { PlanCatalogItem } from '@appsentinel/contracts';
import { PublicHeader } from '@/components/PublicHeader';
import { apiFetch, formatBytes, formatMoneyMinor } from '@/lib/api';

export default function PricingPage() {
  const [plans, setPlans] = useState<PlanCatalogItem[]>([]);
  const [notice, setNotice] = useState<string>('');
  const [interval, setInterval] = useState<'month' | 'year'>('month');
  const [currency, setCurrency] = useState<'INR' | 'USD'>('INR');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ billingMode: string; notice: string; plans: PlanCatalogItem[] }>('/v1/plans')
      .then((res) => {
        setPlans(res.plans);
        setNotice(res.notice);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load plan catalog.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <>
      <PublicHeader />
      <main id="main-content" className="public-main stack" tabIndex={-1} style={{ gap: 22 }}>
        <div className="row-between">
          <div>
            <h1>Transparent Plans &amp; Hard Spending Caps</h1>
            <p className="muted small" style={{ margin: '4px 0 0' }}>
              Active plan catalog loaded directly from the backend policy service. No hidden overages or unimplemented paid promises.
            </p>
          </div>

          <div className="row">
            <div className="row" role="group" aria-label="Billing interval">
              <button
                type="button"
                className={`btn btn-sm ${interval === 'month' ? 'btn-primary' : ''}`}
                aria-pressed={interval === 'month'}
                onClick={() => setInterval('month')}
              >
                Monthly
              </button>
              <button
                type="button"
                className={`btn btn-sm ${interval === 'year' ? 'btn-primary' : ''}`}
                aria-pressed={interval === 'year'}
                onClick={() => setInterval('year')}
              >
                Annual
              </button>
            </div>
            <div className="row" role="group" aria-label="Currency">
              <button
                type="button"
                className={`btn btn-sm ${currency === 'INR' ? 'btn-primary' : ''}`}
                aria-pressed={currency === 'INR'}
                onClick={() => setCurrency('INR')}
              >
                INR (₹)
              </button>
              <button
                type="button"
                className={`btn btn-sm ${currency === 'USD' ? 'btn-primary' : ''}`}
                aria-pressed={currency === 'USD'}
                onClick={() => setCurrency('USD')}
              >
                USD ($)
              </button>
            </div>
          </div>
        </div>

        {notice && (
          <div className="banner banner-warning" role="status">
            <span>
              <strong>Sandbox Pricing Notice:</strong> {notice}
            </span>
          </div>
        )}

        {error && (
          <div className="banner banner-danger" role="alert">
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="card muted">Loading versioned plan catalog…</div>
        ) : (
          <div className="grid-2">
            {plans.map((plan) => {
              const matchingPrice =
                plan.prices.find((p) => p.currency === currency && p.interval === interval) ??
                plan.prices.find((p) => p.currency === currency) ??
                plan.prices[0];

              return (
                <article key={plan.planId} className="card stack" style={{ gap: 14 }}>
                  <div className="row-between">
                    <div>
                      <h2 style={{ fontSize: '1.2rem' }}>{plan.name}</h2>
                      <span className="xs muted mono">{plan.planVersionId}</span>
                    </div>
                    {plan.isPilotHypothesis && <span className="chip chip-neutral">Pilot Hypothesis</span>}
                  </div>

                  <p className="small muted" style={{ margin: 0 }}>
                    {plan.summary}
                  </p>

                  <div>
                    {plan.tier === 'enterprise' ? (
                      <div style={{ fontSize: '1.5rem', fontWeight: 700 }}>Custom Contract</div>
                    ) : matchingPrice ? (
                      <>
                        <div className="tabular" style={{ fontSize: '1.6rem', fontWeight: 800 }}>
                          {formatMoneyMinor(matchingPrice.amountMinor, matchingPrice.currency)}
                          <span className="small muted" style={{ fontWeight: 500 }}>
                            {' '}
                            / {matchingPrice.interval}
                          </span>
                        </div>
                        <div className="xs muted">{matchingPrice.taxNote}</div>
                      </>
                    ) : (
                      <div className="small muted">Not priced for this currency/interval yet.</div>
                    )}
                  </div>

                  <div className="card-elevated stack" style={{ gap: 6, padding: 12 }}>
                    <div className="xs" style={{ fontWeight: 700 }}>
                      Included Monthly Quotas (Hard-Capped by Default)
                    </div>
                    <div className="small tabular">
                      • Static Android APK scans: <strong>{plan.quotas.static_scans}</strong> / period
                    </div>
                    <div className="small tabular">
                      • Monthly artifact volume: <strong>{formatBytes(plan.quotas.artifact_bytes)}</strong> (max{' '}
                      {formatBytes(plan.quotas.max_artifact_upload_bytes)} / upload)
                    </div>
                    <div className="small tabular">
                      • Projects: <strong>{plan.quotas.max_projects}</strong> · Seats:{' '}
                      <strong>{plan.quotas.max_seats}</strong> · Retention:{' '}
                      <strong>{plan.quotas.retention_days} days</strong>
                    </div>
                  </div>

                  <div className="stack" style={{ gap: 6 }}>
                    <div className="xs" style={{ fontWeight: 700 }}>
                      Implemented Now
                    </div>
                    <ul className="small" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 4 }}>
                      <li className="row" style={{ gap: 6 }}>
                        <Check size={14} color="var(--success)" aria-hidden="true" /> Authorized Android APK static audit
                      </li>
                      <li className="row" style={{ gap: 6 }}>
                        <Check size={14} color="var(--success)" aria-hidden="true" /> Matched-scope release comparison
                      </li>
                      <li className="row" style={{ gap: 6 }}>
                        <Check size={14} color="var(--success)" aria-hidden="true" /> Redacted JSON &amp; HTML reports
                      </li>
                      {plan.features.ciGate && (
                        <li className="row" style={{ gap: 6 }}>
                          <Check size={14} color="var(--success)" aria-hidden="true" /> Scoped CI policy gate &amp; CLI
                        </li>
                      )}
                    </ul>
                  </div>

                  {plan.plannedFeatures.length > 0 && (
                    <div className="stack" style={{ gap: 4 }}>
                      <div className="xs muted" style={{ fontWeight: 700 }}>
                        Planned (Not Billed Until Released)
                      </div>
                      <ul className="xs muted" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 3 }}>
                        {plan.plannedFeatures.map((pf) => (
                          <li key={pf} className="row" style={{ gap: 6 }}>
                            <Clock size={12} aria-hidden="true" /> {pf}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div style={{ marginTop: 'auto' }}>
                    {plan.tier === 'enterprise' ? (
                      <Link href="/signup" className="btn" style={{ width: '100%' }}>
                        Create Workspace to Request Contract
                      </Link>
                    ) : (
                      <Link href="/signup" className="btn btn-primary" style={{ width: '100%' }}>
                        {plan.tier === 'free' ? 'Start Free Evaluation' : 'Start Workspace & Test Sandbox Checkout'}
                      </Link>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </>
  );
}
