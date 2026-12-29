'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, CheckCircle2, FileSearch, GitCompare, Shield, Wallet } from 'lucide-react';
import { PublicHeader } from '@/components/PublicHeader';
import { apiFetch, ApiClientError } from '@/lib/api';

export default function HomePage() {
  const router = useRouter();
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function launchSyntheticDemo() {
    setSeeding(true);
    setError(null);
    try {
      const res = await apiFetch<{
        organizationId: string;
        projectId: string | null;
      }>('/v1/dev/seed-pilot', { method: 'POST' });
      if (res.projectId) {
        router.push(`/app/${res.organizationId}/projects/${res.projectId}`);
      } else {
        router.push(`/app/${res.organizationId}/projects`);
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.payload.message
          : 'Could not reach the local AppSentinel API (http://127.0.0.1:4000). Start the API server first.',
      );
      setSeeding(false);
    }
  }

  return (
    <>
      <PublicHeader />
      <main id="main-content" className="public-main stack" tabIndex={-1} style={{ gap: 28 }}>
        <section className="card" style={{ padding: 28 }}>
          <div className="stack" style={{ maxWidth: 820 }}>
            <div className="row">
              <span className="chip chip-info">P0-A + P0-B Pilot Foundation</span>
              <span className="chip chip-warning">Sandbox Billing Mode — No Live Payments</span>
            </div>
            <h1>
              Know what breaks in your Android release, what evidence supports it, and whether the next build actually fixes it.
            </h1>
            <p className="muted" style={{ margin: 0, fontSize: '1.02rem' }}>
              AppSentinel AI is a multi-tenant developer platform for authorized mobile build auditing,
              deterministic OWASP MASVS/MASTG static coverage, matched-scope release comparison,
              and subscription-gated usage governance.
            </p>
            {error && (
              <div role="alert" className="banner banner-danger">
                <span>{error}</span>
              </div>
            )}
            <div className="row" style={{ marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={seeding}
                onClick={launchSyntheticDemo}
              >
                {seeding ? 'Running real synthetic APK pilot…' : 'Launch Synthetic Pilot Demo'}
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <Link href="/signup" className="btn">
                Create New Workspace
              </Link>
              <Link href="/pricing" className="btn btn-ghost">
                Inspect Plans &amp; Quotas
              </Link>
            </div>
            <p className="xs muted" style={{ margin: 0 }}>
              Synthetic Pilot Demo runs two authorized synthetic Android APK fixtures through the real isolated
              Python static analyzer and a verified sandbox billing webhook. Never uploads third-party proprietary apps.
            </p>
          </div>
        </section>

        <section aria-labelledby="implemented-heading" className="stack">
          <h2 id="implemented-heading">Implemented Today (P0-A &amp; P0-B)</h2>
          <div className="grid-2">
            <article className="card stack" style={{ gap: 10 }}>
              <div className="row">
                <Wallet size={20} color="var(--primary)" aria-hidden="true" />
                <h3>Subscription-First Billing &amp; Spending Ledger</h3>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Versioned plan catalog in integer minor units, HMAC-SHA256 webhook-authoritative activation,
                out-of-order &amp; replay protection, race-safe atomic quota reservations, configurable hard spend caps,
                and idempotent settlement/release on cancellation.
              </p>
            </article>

            <article className="card stack" style={{ gap: 10 }}>
              <div className="row">
                <FileSearch size={20} color="var(--primary)" aria-hidden="true" />
                <h3>Quarantined Android APK Static Audit</h3>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Expiring target-scope authorization (public mode cannot invoke private scans), zip-slip/symlink/bomb
                quarantine validation, real binary AndroidManifest.xml (AXML) and DEX string parsing in an isolated
                worker, SHA-256 rule manifest verification, and defense-in-depth secret masking.
              </p>
            </article>

            <article className="card stack" style={{ gap: 10 }}>
              <div className="row">
                <GitCompare size={20} color="var(--primary)" aria-hidden="true" />
                <h3>Matched-Scope Comparison &amp; Policy Gate</h3>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Compares base vs candidate releases by stable fingerprint and matching rule version. Missing or skipped
                coverage is classified as <code className="mono">NOT_RETESTED</code> and triggers{' '}
                <code className="mono">INCOMPLETE</code> — never falsely counted as a verified fix.
              </p>
            </article>

            <article className="card stack" style={{ gap: 10 }}>
              <div className="row">
                <Shield size={20} color="var(--primary)" aria-hidden="true" />
                <h3>Restricted Operator Console &amp; Audit Trail</h3>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Separated internal staff roles with mandatory TOTP MFA, sanitized customer directory (zero APK or secret
                access), billing reconciliation, safe idempotent job retries, audited feature flags, and append-only audit logs.
              </p>
            </article>
          </div>
        </section>

        <section aria-labelledby="roadmap-heading" className="card stack">
          <h2 id="roadmap-heading">Transparent Scope Boundaries &amp; Planned Roadmap</h2>
          <div className="grid-2">
            <div>
              <h3 className="small">Explicit Non-Promises</h3>
              <ul className="small muted" style={{ paddingInlineStart: 18, margin: '8px 0 0' }}>
                <li>No claim of 100% vulnerability detection or regulatory certification.</li>
                <li>No unauthorized scanning of third-party store apps or FairPlay/DRM bypass.</li>
                <li>No live billing charges until merchant, legal, tax, and security reviews complete.</li>
              </ul>
            </div>
            <div>
              <h3 className="small">Planned Milestones (Not Yet Enabled)</h3>
              <ul className="small muted" style={{ paddingInlineStart: 18, margin: '8px 0 0' }}>
                <li>
                  <CheckCircle2 size={13} aria-hidden="true" /> P0/P1: Flutter first-party SDK &amp; production observability slice
                </li>
                <li>
                  <CheckCircle2 size={13} aria-hidden="true" /> P1: Android scripted runtime lab, API contracts, RCA &amp; iOS Mac runner
                </li>
                <li>
                  <CheckCircle2 size={13} aria-hidden="true" /> P2/P3: Visual baselines, signed Health Passport, private enterprise runners
                </li>
              </ul>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
