'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import { PublicHeader } from '@/components/PublicHeader';
import { StatusChip } from '@/components/StatusChip';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { apiFetch, ApiClientError, formatDateTime, formatMoneyMinor } from '@/lib/api';

type AdminTab =
  | 'overview'
  | 'customers'
  | 'billing'
  | 'usage'
  | 'jobs'
  | 'rules'
  | 'flags'
  | 'support'
  | 'audit';

export default function AdminConsolePage() {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<any>(null);
  const [customers, setCustomers] = useState<any>(null);
  const [billing, setBilling] = useState<any>(null);
  const [usage, setUsage] = useState<any>(null);
  const [jobs, setJobs] = useState<any[]>([]);
  const [rules, setRules] = useState<any>(null);
  const [flags, setFlags] = useState<any[]>([]);
  const [support, setSupport] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [retryRunId, setRetryRunId] = useState<string | null>(null);
  const [retryReason, setRetryReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const ov = await apiFetch('/v1/admin/overview');
      setOverview(ov);
      const [cust, bill, usg, jbs, rls, flg, sup, aud] = await Promise.all([
        apiFetch('/v1/admin/customers').catch(() => null),
        apiFetch('/v1/admin/billing').catch(() => null),
        apiFetch('/v1/admin/usage').catch(() => null),
        apiFetch<any[]>('/v1/admin/jobs').catch(() => []),
        apiFetch('/v1/admin/rules').catch(() => null),
        apiFetch<any[]>('/v1/admin/flags').catch(() => []),
        apiFetch<any[]>('/v1/admin/support').catch(() => []),
        apiFetch<any[]>('/v1/admin/audit').catch(() => []),
      ]);
      setCustomers(cust);
      setBilling(bill);
      setUsage(usg);
      setJobs(jbs);
      setRules(rls);
      setFlags(flg);
      setSupport(sup);
      setAudit(aud);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(`${err.payload.message}${err.payload.recommendedAction ? ` — ${err.payload.recommendedAction}` : ''}`);
      } else {
        setError('Unable to reach internal operator API.');
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleReconcile() {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await apiFetch<{ checkedCount: number; discrepancyCount: number }>(
        '/v1/admin/billing/reconcile',
        { method: 'POST' },
      );
      setNotice(
        `Billing reconciliation finished: checked ${res.checkedCount} subscription(s), discrepancies=${res.discrepancyCount}.`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Reconciliation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleFlag(key: string, currentEnabled: boolean) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await apiFetch(`/v1/admin/flags/${key}`, {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: !currentEnabled,
          rolloutScope: !currentEnabled ? 'global' : 'disabled',
          reason: `Operator toggled ${key} via restricted console`,
        }),
      });
      setNotice(`Feature flag '${key}' updated and audited.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to update flag.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmRetry() {
    if (!retryRunId || retryReason.trim().length < 6) {
      setError('Provide an auditable reason (min 6 characters) before retrying a failed job.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ retryRunId: string }>(`/v1/admin/jobs/${retryRunId}/retry`, {
        method: 'POST',
        body: JSON.stringify({ reason: retryReason.trim() }),
      });
      setRetryRunId(null);
      setRetryReason('');
      setNotice(`Safe idempotent retry queued (${res.retryRunId}) under existing tenant scope & quota.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Retry failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PublicHeader />
      <main id="main-content" className="public-main stack" tabIndex={-1} style={{ gap: 20 }}>
        <div className="banner banner-warning">
          <ShieldAlert size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>INTERNAL OPERATOR CONSOLE — RESTRICTED MFA WORKSPACE (Section 30)</strong>
            <div className="xs muted">
              Least-privilege staff access only. No silent customer impersonation, no APK binary download, no secret
              display, and every privileged action is recorded in the append-only audit log.
            </div>
          </div>
        </div>

        {loading && <div className="card muted">Verifying operator role &amp; MFA session…</div>}

        {error && (
          <div role="alert" className="card stack">
            <div className="banner banner-danger">
              <span>{error}</span>
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              Sign in with an MFA-verified internal operator account on the{' '}
              <Link href="/login">Login page</Link> (you can use the local dev helper button on <code className="mono">/login</code>{' '}
              to seed and prefill the synthetic operator TOTP login).
            </p>
          </div>
        )}

        {notice && (
          <div role="status" className="banner banner-success">
            <span>{notice}</span>
          </div>
        )}

        {overview && (
          <>
            <div className="row-between">
              <div>
                <h1>AppSentinel Operations &amp; Commercial Governance</h1>
                <div className="xs muted">
                  Snapshot: {formatDateTime(overview.generatedAt)} · Billing mode:{' '}
                  <strong className="mono">{overview.billingMode}</strong>
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={loadAll}>
                <RefreshCw size={14} aria-hidden="true" />
                Refresh
              </button>
            </div>

            <div className="tablist" role="tablist" aria-label="Operator console modules">
              {(
                [
                  ['overview', 'Overview'],
                  ['customers', 'Customers'],
                  ['billing', 'Billing & Recon'],
                  ['usage', 'Usage & Cost'],
                  ['jobs', 'Jobs'],
                  ['rules', 'Rules Catalog'],
                  ['flags', 'Feature Flags'],
                  ['support', 'Support Queue'],
                  ['audit', 'Audit Log'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className="tab-btn"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === 'overview' && (
              <div className="stack" style={{ gap: 18 }}>
                <section className="kpi-grid" aria-label="Operator KPIs">
                  <div className="card stack" style={{ gap: 4 }}>
                    <div className="xs muted">Organizations / Active Paid</div>
                    <div className="tabular" style={{ fontSize: '1.5rem', fontWeight: 800 }}>
                      {overview.kpis.organizationCount}{' '}
                      <span className="small muted">/ {overview.kpis.activePaidSubscriptions} paid</span>
                    </div>
                    <div className="xs muted">Trials: {overview.kpis.activeTrials}</div>
                  </div>

                  <div className="card stack" style={{ gap: 4 }}>
                    <div className="xs muted">Sandbox Recurring MRR (INR)</div>
                    <div className="tabular" style={{ fontSize: '1.5rem', fontWeight: 800 }}>
                      {formatMoneyMinor(overview.kpis.verifiedSandboxMrrInrMinor, 'INR')}
                    </div>
                    <div className="xs muted">Verified sandbox subscriptions only (not cash/profit)</div>
                  </div>

                  <div className="card stack" style={{ gap: 4 }}>
                    <div className="xs muted">Modeled Internal Worker Cost</div>
                    <div className="tabular" style={{ fontSize: '1.5rem', fontWeight: 800 }}>
                      {formatMoneyMinor(overview.kpis.estimatedInternalWorkerCostMinor, 'INR')}
                    </div>
                    <div className="xs muted">Across {overview.kpis.settledStaticScans} settled static scan(s)</div>
                  </div>

                  <div className="card stack" style={{ gap: 4 }}>
                    <div className="xs muted">Job Failure Rate</div>
                    <div className="tabular" style={{ fontSize: '1.5rem', fontWeight: 800 }}>
                      {overview.kpis.jobFailureRatePct}%
                    </div>
                    <div className="xs muted">
                      {overview.kpis.failedRuns} failed/rejected of {overview.kpis.totalRuns} total runs
                    </div>
                  </div>
                </section>

                <section className="card stack">
                  <h2>Metric Definitions &amp; Freshness</h2>
                  <ul className="small muted" style={{ margin: 0, paddingInlineStart: 18 }}>
                    <li>
                      <strong>Verified Sandbox MRR:</strong> {overview.metricDefinitions.verifiedSandboxMrrInrMinor}
                    </li>
                    <li>
                      <strong>Estimated Internal Worker Cost:</strong>{' '}
                      {overview.metricDefinitions.estimatedInternalWorkerCostMinor}
                    </li>
                    <li>
                      <strong>Job Failure Rate:</strong> {overview.metricDefinitions.jobFailureRatePct}
                    </li>
                  </ul>
                </section>
              </div>
            )}

            {tab === 'customers' && customers && (
              <section className="card stack">
                <div className="banner banner-info small">
                  <span>{customers.privacyNotice}</span>
                </div>
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="admin-cust-cap">
                  <table className="data-table stack-mobile">
                    <caption id="admin-cust-cap">Sanitized tenant organizations</caption>
                    <thead>
                      <tr>
                        <th scope="col">Organization</th>
                        <th scope="col">Plan Tier</th>
                        <th scope="col">Subscription State</th>
                        <th scope="col">Projects</th>
                        <th scope="col">Open Tickets</th>
                        <th scope="col">Period End</th>
                      </tr>
                    </thead>
                    <tbody>
                      {customers.customers.map((c: any) => (
                        <tr key={c.organizationId}>
                          <th scope="row">
                            <div>{c.name}</div>
                            <div className="xs mono muted">{c.organizationId}</div>
                          </th>
                          <td data-label="Plan" className="mono small">
                            {c.planTier}
                          </td>
                          <td data-label="State">
                            <StatusChip value={c.subscriptionState} />
                          </td>
                          <td data-label="Projects" className="tabular">
                            {c.projectCount}
                          </td>
                          <td data-label="Tickets" className="tabular">
                            {c.openSupportTickets}
                          </td>
                          <td data-label="Period End" className="small muted">
                            {formatDateTime(c.currentPeriodEnd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {tab === 'billing' && billing && (
              <section className="card stack">
                <div className="row-between">
                  <h2>Verified Webhook Events &amp; Reconciliation</h2>
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={handleReconcile}>
                    Run Billing Reconciliation
                  </button>
                </div>
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="admin-bill-cap">
                  <table className="data-table stack-mobile">
                    <caption id="admin-bill-cap">Recent verified billing webhook events</caption>
                    <thead>
                      <tr>
                        <th scope="col">Event Ref</th>
                        <th scope="col">Provider</th>
                        <th scope="col">Event Type</th>
                        <th scope="col">Outcome</th>
                        <th scope="col">Processed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {billing.recentWebhookEvents.map((e: any) => (
                        <tr key={e.id}>
                          <th scope="row" className="mono xs">
                            {e.providerEventRef}
                          </th>
                          <td data-label="Provider" className="mono xs">
                            {e.provider}
                          </td>
                          <td data-label="Type" className="mono xs">
                            {e.eventType}
                          </td>
                          <td data-label="Outcome">
                            <StatusChip value={e.normalizedOutcome === 'APPLIED' ? 'COMPLETED' : 'REVIEW'} label={e.normalizedOutcome} />
                          </td>
                          <td data-label="Processed" className="small muted">
                            {formatDateTime(e.processedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {tab === 'usage' && usage && (
              <section className="card stack">
                <h2>Aggregated Platform Usage &amp; Estimated Operating Cost</h2>
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="admin-usg-cap">
                  <table className="data-table stack-mobile">
                    <caption id="admin-usg-cap">Settled usage meters across tenants</caption>
                    <thead>
                      <tr>
                        <th scope="col">Meter</th>
                        <th scope="col">Settled Units</th>
                        <th scope="col">Events</th>
                        <th scope="col">Estimated Internal Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.aggregatedMeters.map((m: any) => (
                        <tr key={m.meter}>
                          <th scope="row" className="mono">
                            {m.meter}
                          </th>
                          <td data-label="Units" className="tabular">
                            {m.settledUnits}
                          </td>
                          <td data-label="Events" className="tabular">
                            {m.eventCount}
                          </td>
                          <td data-label="Est. Cost" className="tabular">
                            {formatMoneyMinor(m.estimatedInternalCostMinor, 'INR')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {tab === 'jobs' && (
              <section className="card stack">
                <h2>Static Worker Job Queue (Safe Idempotent Operations Only)</h2>
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="admin-jobs-cap">
                  <table className="data-table stack-mobile">
                    <caption id="admin-jobs-cap">Recent worker runs</caption>
                    <thead>
                      <tr>
                        <th scope="col">Run ID</th>
                        <th scope="col">Status</th>
                        <th scope="col">Scanner / Ruleset</th>
                        <th scope="col">Sanitized Error</th>
                        <th scope="col">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jobs.map((j) => (
                        <tr key={j.runId}>
                          <th scope="row" className="mono xs">
                            {j.runId}
                          </th>
                          <td data-label="Status">
                            <StatusChip value={j.status} />
                          </td>
                          <td data-label="Version" className="mono xs">
                            {j.scannerVersion ?? '—'} / v{j.rulesetVersion ?? '—'}
                          </td>
                          <td data-label="Error" className="small muted">
                            {j.sanitizedError ?? '—'}
                          </td>
                          <td data-label="Action">
                            {j.status === 'FAILED' ? (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setRetryRunId(j.runId)}
                              >
                                Safe Retry
                              </button>
                            ) : (
                              <span className="xs muted">No manual override</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {tab === 'rules' && rules && (
              <section className="card stack">
                <div className="row-between">
                  <div>
                    <h2>Signed Static Rule Catalog (v{rules.manifest.rulesetVersion})</h2>
                    <div className="xs mono muted">SHA-256: {rules.manifest.canonicalDigestSha256}</div>
                  </div>
                  <StatusChip value="ACTIVE" label="Manifest Integrity Verified" />
                </div>
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="admin-rules-cap">
                  <table className="data-table stack-mobile">
                    <caption id="admin-rules-cap">Verified OWASP MASVS static rules</caption>
                    <thead>
                      <tr>
                        <th scope="col">Rule ID</th>
                        <th scope="col">Severity</th>
                        <th scope="col">Gate Required</th>
                        <th scope="col">Title</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rules.rules.map((r: any) => (
                        <tr key={r.ruleId}>
                          <th scope="row" className="mono">
                            {r.ruleId}
                          </th>
                          <td data-label="Severity">
                            <StatusChip value={r.severity} />
                          </td>
                          <td data-label="Required">{r.requiredForReleaseGate ? 'Yes' : 'No'}</td>
                          <td data-label="Title" className="small">
                            {r.title}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {tab === 'flags' && (
              <section className="card stack">
                <div className="banner banner-info small">
                  <span>
                    Safety invariant: Feature flags can pause or stage rollout of capabilities, but can NEVER bypass
                    customer consent, target scope authorization, tenant isolation, or spending caps.
                  </span>
                </div>
                <div className="stack" style={{ gap: 10 }}>
                  {flags.map((f) => (
                    <div key={f.key} className="card-elevated row-between" style={{ padding: 12 }}>
                      <div>
                        <strong className="mono">{f.key}</strong>
                        <div className="small muted">{f.description}</div>
                      </div>
                      <div className="row">
                        <StatusChip value={f.enabled ? 'ACTIVE' : 'INCOMPLETE'} label={f.enabled ? 'Enabled' : 'Disabled'} />
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => handleToggleFlag(f.key, f.enabled)}
                        >
                          {f.enabled ? 'Pause' : 'Enable'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {tab === 'support' && (
              <section className="card stack">
                <h2>Support Queue (Sanitized Diagnostics Only)</h2>
                {support.length === 0 ? (
                  <p className="small muted">No open support tickets.</p>
                ) : (
                  <div className="stack" style={{ gap: 10 }}>
                    {support.map((t) => (
                      <article key={t.id} className="card-elevated stack" style={{ gap: 6, padding: 12 }}>
                        <div className="row-between">
                          <strong>
                            {t.organizationName} · {t.subject}
                          </strong>
                          <StatusChip value={t.status} />
                        </div>
                        <p className="small muted" style={{ margin: 0 }}>
                          {t.descriptionRedacted}
                        </p>
                        <div className="xs mono muted">
                          Correlation: {t.correlationId} · Category: {t.category}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {tab === 'audit' && (
              <section className="card stack">
                <h2>Platform Append-Only Audit Trail</h2>
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="admin-audit-cap">
                  <table className="data-table stack-mobile">
                    <caption id="admin-audit-cap">Immutable security, billing, and operator actions</caption>
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Actor</th>
                        <th scope="col">Action</th>
                        <th scope="col">Resource</th>
                        <th scope="col">Correlation ID</th>
                      </tr>
                    </thead>
                    <tbody>
                      {audit.map((a) => (
                        <tr key={a.id}>
                          <td data-label="Time" className="small muted">
                            {formatDateTime(a.createdAt)}
                          </td>
                          <td data-label="Actor" className="small">
                            {a.actorEmail ?? 'system'} <span className="xs mono muted">({a.actorRole})</span>
                          </td>
                          <th scope="row" className="mono small">
                            {a.action}
                          </th>
                          <td data-label="Resource" className="mono xs">
                            {a.resourceType}
                          </td>
                          <td data-label="Correlation" className="mono xs muted">
                            {a.correlationId}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}

        <ConfirmDialog
          open={Boolean(retryRunId)}
          title="Confirm Safe Idempotent Job Retry"
          confirmLabel="Queue Safe Retry"
          busy={busy}
          onConfirm={handleConfirmRetry}
          onClose={() => setRetryRunId(null)}
        >
          <p className="small muted" style={{ margin: 0 }}>
            Retries re-validate the original authorization scope and tenant quota reservation. Operators cannot bypass
            entitlements or mark failed runs passed.
          </p>
          <div className="field">
            <label htmlFor="retry-reason">Operator audit reason</label>
            <input
              id="retry-reason"
              className="input"
              required
              minLength={6}
              value={retryReason}
              onChange={(e) => setRetryReason(e.target.value)}
              placeholder="e.g. Transient worker timeout confirmed via correlation ID"
            />
          </div>
        </ConfirmDialog>
      </main>
    </>
  );
}
