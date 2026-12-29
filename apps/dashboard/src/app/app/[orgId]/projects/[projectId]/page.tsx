'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { GitCompare, PlayCircle, Plus } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusChip } from '@/components/StatusChip';
import { apiFetch, ApiClientError, formatDateTime } from '@/lib/api';

interface ProjectDetail {
  id: string;
  name: string;
  platform: string;
  framework: string;
  packageIdentifier: string;
  defaultEnvironment: string;
}

interface ReleaseSummary {
  id: string;
  versionName: string;
  buildNumber: string;
  artifactSha256: string;
  environment: string;
  createdAt: string;
  latestRun: { id: string; status: string; completedAt: string | null } | null;
  gateDecision: string | null;
}

interface ScopeItem {
  id: string;
  environment: string;
  packageIdentifier: string;
  allowPrivateStaticAudit: boolean;
  ownerAttestation: string;
  expiresAt: string;
  revokedAt: string | null;
}

interface BillingStatusLite {
  subscription: { planName: string; state: string };
  usage: Array<{ meter: string; consumed: number; reserved: number; hardCap: number; remaining: number }>;
}

export default function ProjectOverviewPage() {
  const { orgId, projectId } = useParams<{ orgId: string; projectId: string }>();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [releases, setReleases] = useState<ReleaseSummary[]>([]);
  const [scopes, setScopes] = useState<ScopeItem[]>([]);
  const [billing, setBilling] = useState<BillingStatusLite | null>(null);
  const [latestFindingCount, setLatestFindingCount] = useState<{ highCrit: number; total: number } | null>(null);
  const [latestCoverage, setLatestCoverage] = useState<{ executed: number; total: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showScopeForm, setShowScopeForm] = useState(false);
  const [scopeEnv, setScopeEnv] = useState('staging');
  const [attestation, setAttestation] = useState('Authorized owner staging build for static release auditing.');
  const [daysValid, setDaysValid] = useState('60');
  const [savingScope, setSavingScope] = useState(false);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [p, rels, scs, bill] = await Promise.all([
        apiFetch<ProjectDetail>(`/v1/projects/${projectId}`),
        apiFetch<ReleaseSummary[]>(`/v1/projects/${projectId}/releases`),
        apiFetch<ScopeItem[]>(`/v1/projects/${projectId}/scopes`),
        apiFetch<BillingStatusLite>(`/v1/organizations/${orgId}/billing/status`),
      ]);
      setProject(p);
      setReleases(rels);
      setScopes(scs);
      setBilling(bill);

      const newest = rels[0];
      if (newest?.latestRun) {
        const [fList, covList] = await Promise.all([
          apiFetch<Array<{ severity: string; confidence: string; status: string }>>(
            `/v1/releases/${newest.id}/findings`,
          ),
          apiFetch<Array<{ status: string }>>(`/v1/runs/${newest.latestRun.id}/coverage`),
        ]);
        const highCrit = fList.filter(
          (f) => (f.severity === 'critical' || f.severity === 'high') && f.status === 'open',
        ).length;
        setLatestFindingCount({ highCrit, total: fList.length });
        const executed = covList.filter(
          (c) => c.status === 'EXECUTED_PASS' || c.status === 'EXECUTED_FAIL',
        ).length;
        setLatestCoverage({ executed, total: covList.length });
      } else {
        setLatestFindingCount(null);
        setLatestCoverage(null);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load project overview.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [orgId, projectId]);

  async function handleCreateScope(e: React.FormEvent) {
    e.preventDefault();
    if (!project) return;
    setSavingScope(true);
    setError(null);
    try {
      const expiresAt = new Date(Date.now() + Number(daysValid || 30) * 86_400_000).toISOString();
      await apiFetch(`/v1/projects/${projectId}/scopes`, {
        method: 'POST',
        body: JSON.stringify({
          environment: scopeEnv,
          packageIdentifier: project.packageIdentifier,
          allowedDomains: [],
          allowPrivateStaticAudit: scopeEnv !== 'public_insight',
          ownerAttestation: attestation,
          expiresAt,
        }),
      });
      setShowScopeForm(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to create scope.');
    } finally {
      setSavingScope(false);
    }
  }

  const scanMeter = billing?.usage.find((u) => u.meter === 'static_scans');
  const latestRelease = releases[0] ?? null;

  return (
    <AppShell orgId={orgId} projectId={projectId} pageTitle={project ? `${project.name} · Overview` : 'Project Overview'}>
      <div className="stack" style={{ gap: 20 }}>
        <div className="row-between">
          <div>
            <h1>{project?.name ?? 'Project Overview'}</h1>
            {project && (
              <div className="small muted row" style={{ marginTop: 4 }}>
                <code className="mono">{project.packageIdentifier}</code>
                <span>·</span>
                <span>{project.platform}</span>
                <span>·</span>
                <span>{project.framework}</span>
              </div>
            )}
          </div>
          <div className="row">
            <Link href={`/app/${orgId}/projects/${projectId}/compare`} className="btn">
              <GitCompare size={16} aria-hidden="true" />
              Compare Releases
            </Link>
            <Link href={`/app/${orgId}/projects/${projectId}/scans/new`} className="btn btn-primary">
              <PlayCircle size={16} aria-hidden="true" />
              New Static Scan
            </Link>
          </div>
        </div>

        {error && (
          <div role="alert" className="banner banner-danger">
            <span>{error}</span>
          </div>
        )}

        {/* 4 Primary KPI Tiles (Section 21.3B — explicit denominators & unavailable states) */}
        <section aria-label="Release readiness indicators" className="kpi-grid">
          <div className="card stack" style={{ gap: 6 }}>
            <div className="xs muted">Latest Release Gate</div>
            <div>
              {latestRelease?.gateDecision ? (
                <StatusChip value={latestRelease.gateDecision} />
              ) : (
                <span className="chip chip-neutral">NOT SCANNED</span>
              )}
            </div>
            <div className="xs muted">
              {latestRelease
                ? `Release ${latestRelease.versionName} (${latestRelease.buildNumber})`
                : 'Upload an authorized APK to evaluate'}
            </div>
          </div>

          <div className="card stack" style={{ gap: 6 }}>
            <div className="xs muted">Open High / Critical Findings</div>
            <div className="tabular" style={{ fontSize: '1.55rem', fontWeight: 800 }}>
              {latestFindingCount ? `${latestFindingCount.highCrit}` : '—'}
              {latestFindingCount && (
                <span className="small muted" style={{ fontWeight: 500 }}>
                  {' '}
                  / {latestFindingCount.total} total
                </span>
              )}
            </div>
            <div className="xs muted">From latest completed static run</div>
          </div>

          <div className="card stack" style={{ gap: 6 }}>
            <div className="xs muted">Static Rule Coverage</div>
            <div className="tabular" style={{ fontSize: '1.55rem', fontWeight: 800 }}>
              {latestCoverage ? `${latestCoverage.executed} / ${latestCoverage.total}` : '0 / 10'}
            </div>
            <div className="xs muted">Executed rules / ruleset denominator</div>
          </div>

          <div className="card stack" style={{ gap: 6 }}>
            <div className="xs muted">Monthly Scan Allowance</div>
            <div className="tabular" style={{ fontSize: '1.55rem', fontWeight: 800 }}>
              {scanMeter ? `${scanMeter.remaining} / ${scanMeter.hardCap}` : '—'}
            </div>
            <div className="xs muted">
              {billing ? `${billing.subscription.planName} (${billing.subscription.state})` : 'Loading quota…'}
            </div>
          </div>
        </section>

        <div className="two-col">
          {/* Releases & Policy Gates Table */}
          <section className="card stack" aria-labelledby="releases-heading">
            <div className="row-between">
              <h2 id="releases-heading">Audited Releases</h2>
              {releases.length >= 2 && (
                <Link
                  href={`/app/${orgId}/projects/${projectId}/compare?base=${releases[1].id}&candidate=${releases[0].id}`}
                  className="btn btn-sm"
                >
                  Compare Latest 2 Builds
                </Link>
              )}
            </div>

            {loading ? (
              <p className="small muted">Loading releases…</p>
            ) : releases.length === 0 ? (
              <div className="card-elevated stack" style={{ gap: 10 }}>
                <div style={{ fontWeight: 600 }}>No releases audited yet</div>
                <p className="small muted" style={{ margin: 0 }}>
                  Verify an authorization scope on the right, then launch your first quarantined Android APK scan.
                </p>
                <div>
                  <Link href={`/app/${orgId}/projects/${projectId}/scans/new`} className="btn btn-primary btn-sm">
                    Start First Static Scan
                  </Link>
                </div>
              </div>
            ) : (
              <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="releases-table-cap">
                <table className="data-table stack-mobile">
                  <caption id="releases-table-cap">Project releases and deterministic gate decisions</caption>
                  <thead>
                    <tr>
                      <th scope="col">Version</th>
                      <th scope="col">SHA-256</th>
                      <th scope="col">Run Status</th>
                      <th scope="col">Gate Decision</th>
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {releases.map((r) => (
                      <tr key={r.id}>
                        <th scope="row">
                          <div className="mono">{r.versionName}</div>
                          <div className="xs muted">build {r.buildNumber}</div>
                        </th>
                        <td data-label="SHA-256" className="mono xs">
                          {r.artifactSha256.slice(0, 14)}…
                        </td>
                        <td data-label="Run Status">
                          {r.latestRun ? <StatusChip value={r.latestRun.status} /> : <span className="muted">Pending</span>}
                        </td>
                        <td data-label="Gate Decision">
                          {r.gateDecision ? <StatusChip value={r.gateDecision} /> : <span className="muted">—</span>}
                        </td>
                        <td data-label="Action">
                          <Link
                            href={`/app/${orgId}/projects/${projectId}/releases/${r.id}`}
                            className="btn btn-sm"
                          >
                            Inspect Findings
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Authorized Target Scopes */}
          <section className="card stack" aria-labelledby="scopes-heading">
            <div className="row-between">
              <h2 id="scopes-heading">Authorization Scopes</h2>
              <button type="button" className="btn btn-sm" onClick={() => setShowScopeForm((v) => !v)}>
                <Plus size={14} aria-hidden="true" />
                Add Scope
              </button>
            </div>

            {showScopeForm && (
              <form onSubmit={handleCreateScope} className="card-elevated stack" style={{ gap: 10 }}>
                <div className="field">
                  <label htmlFor="sc-env">Environment</label>
                  <select
                    id="sc-env"
                    className="select"
                    value={scopeEnv}
                    onChange={(e) => setScopeEnv(e.target.value)}
                  >
                    <option value="staging">Staging (Private Static Audit Permitted)</option>
                    <option value="development">Development (Private Static Audit Permitted)</option>
                    <option value="public_insight">Public Listing Insight (Private Scan Blocked)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="sc-att">Owner authorization attestation</label>
                  <textarea
                    id="sc-att"
                    className="textarea"
                    required
                    minLength={10}
                    value={attestation}
                    onChange={(e) => setAttestation(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="sc-days">Validity (days)</label>
                  <input
                    id="sc-days"
                    type="number"
                    min={1}
                    max={365}
                    className="input"
                    value={daysValid}
                    onChange={(e) => setDaysValid(e.target.value)}
                  />
                </div>
                <div className="row">
                  <button type="submit" className="btn btn-primary btn-sm" disabled={savingScope}>
                    {savingScope ? 'Authorizing…' : 'Save Scope'}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setShowScopeForm(false)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {scopes.length === 0 ? (
              <div className="banner banner-warning">
                <span>No active scope configured. A verified non-expired scope is mandatory before scanning.</span>
              </div>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                {scopes.map((s) => (
                  <div key={s.id} className="card-elevated stack" style={{ gap: 6, padding: 12 }}>
                    <div className="row-between">
                      <strong className="mono small">{s.environment}</strong>
                      <StatusChip
                        value={s.allowPrivateStaticAudit ? 'ACTIVE' : 'INCOMPLETE'}
                        label={s.allowPrivateStaticAudit ? 'Private Static Allowed' : 'Public Insight Only'}
                      />
                    </div>
                    <div className="xs muted">{s.ownerAttestation}</div>
                    <div className="xs muted mono">
                      Pkg: {s.packageIdentifier} · Expires: {formatDateTime(s.expiresAt)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
}
