'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import { StatusChip } from '@/components/StatusChip';
import { apiFetch, ApiClientError } from '@/lib/api';

interface ReleaseOption {
  id: string;
  versionName: string;
  buildNumber: string;
  artifactSha256: string;
  gateDecision: string | null;
}

interface ComparisonPayload {
  comparableScope: boolean;
  comparabilityWarnings: string[];
  counts: {
    new: number;
    existing: number;
    resolvedVerified: number;
    reopened: number;
    notRetested: number;
  };
  candidateGate: { effectiveDecision: string; computedDecision: string; disclaimer: string };
  items: Array<{
    fingerprint: string;
    ruleId: string;
    ruleVersion: string;
    title: string;
    severity: string;
    confidence: string;
    affectedComponent: string;
    classification: string;
    rationale: string;
  }>;
  coverageChanges: Array<{
    ruleId: string;
    baseStatus: string;
    candidateStatus: string;
    comparable: boolean;
    note: string;
  }>;
}

function CompareInner() {
  const { orgId, projectId } = useParams<{ orgId: string; projectId: string }>();
  const searchParams = useSearchParams();

  const [releases, setReleases] = useState<ReleaseOption[]>([]);
  const [baseId, setBaseId] = useState(searchParams.get('base') ?? '');
  const [candidateId, setCandidateId] = useState(searchParams.get('candidate') ?? '');
  const [result, setResult] = useState<ComparisonPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<ReleaseOption[]>(`/v1/projects/${projectId}/releases`)
      .then((list) => {
        setReleases(list);
        if (!candidateId && list[0]) setCandidateId(list[0].id);
        if (!baseId && list[1]) setBaseId(list[1].id);
      })
      .catch((err) => setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load releases.'));
  }, [projectId]);

  useEffect(() => {
    if (!baseId || !candidateId || baseId === candidateId) {
      setResult(null);
      return;
    }
    setLoading(true);
    setError(null);
    apiFetch<ComparisonPayload>(
      `/v1/projects/${projectId}/compare?base=${encodeURIComponent(baseId)}&candidate=${encodeURIComponent(candidateId)}`,
    )
      .then(setResult)
      .catch((err) => setError(err instanceof ApiClientError ? err.payload.message : 'Comparison failed.'))
      .finally(() => setLoading(false));
  }, [projectId, baseId, candidateId]);

  return (
    <AppShell orgId={orgId} projectId={projectId} pageTitle="Release Comparison">
      <div className="stack" style={{ gap: 20 }}>
        <div>
          <h1>Matched-Scope Release Comparison</h1>
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            A finding is marked <code className="mono">RESOLVED_VERIFIED</code> only when the matching rule and rule
            version executed cleanly in the candidate build. Skipped or missing checks are classified as{' '}
            <code className="mono">NOT_RETESTED</code>.
          </p>
        </div>

        <section className="card grid-2">
          <div className="field">
            <label htmlFor="cmp-base">Baseline release</label>
            <select
              id="cmp-base"
              className="select"
              value={baseId}
              onChange={(e) => setBaseId(e.target.value)}
            >
              <option value="">Select baseline release…</option>
              {releases.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.versionName} (build {r.buildNumber}) · {r.gateDecision ?? 'unscanned'}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="cmp-cand">Candidate release</label>
            <select
              id="cmp-cand"
              className="select"
              value={candidateId}
              onChange={(e) => setCandidateId(e.target.value)}
            >
              <option value="">Select candidate release…</option>
              {releases.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.versionName} (build {r.buildNumber}) · {r.gateDecision ?? 'unscanned'}
                </option>
              ))}
            </select>
          </div>
        </section>

        {error && (
          <div role="alert" className="banner banner-danger">
            <span>{error}</span>
          </div>
        )}

        {releases.length < 2 && (
          <div className="banner banner-info">
            <span>Upload and scan at least two releases in this project to run a matched-scope comparison.</span>
          </div>
        )}

        {loading && <div className="card muted">Computing matched-scope finding diff…</div>}

        {result && (
          <>
            {!result.comparableScope && (
              <div className="banner banner-warning" role="alert">
                <div className="stack" style={{ gap: 4 }}>
                  <strong>Coverage comparability warning</strong>
                  {result.comparabilityWarnings.map((w, i) => (
                    <div key={i} className="small">
                      • {w}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <section className="kpi-grid" aria-label="Comparison delta summary">
              <div className="card stack" style={{ gap: 4 }}>
                <div className="xs muted">Verified Fixes</div>
                <div className="tabular" style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--success)' }}>
                  {result.counts.resolvedVerified}
                </div>
                <div className="xs muted">Matching rule executed &amp; passed</div>
              </div>
              <div className="card stack" style={{ gap: 4 }}>
                <div className="xs muted">Persistent (Existing)</div>
                <div className="tabular" style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--warning)' }}>
                  {result.counts.existing}
                </div>
                <div className="xs muted">Still reproduces in candidate</div>
              </div>
              <div className="card stack" style={{ gap: 4 }}>
                <div className="xs muted">New / Reopened</div>
                <div className="tabular" style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--danger)' }}>
                  {result.counts.new + result.counts.reopened}
                </div>
                <div className="xs muted">
                  New: {result.counts.new} · Reopened: {result.counts.reopened}
                </div>
              </div>
              <div className="card stack" style={{ gap: 4 }}>
                <div className="xs muted">Not Retested</div>
                <div className="tabular" style={{ fontSize: '1.6rem', fontWeight: 800 }}>
                  {result.counts.notRetested}
                </div>
                <div className="xs muted">Never counted as resolved</div>
              </div>
            </section>

            <section className="card stack">
              <div className="row-between">
                <h2>Finding Delta ({result.items.length})</h2>
                <div className="row">
                  <span className="xs muted">Candidate Gate:</span>
                  <StatusChip value={result.candidateGate.effectiveDecision} />
                </div>
              </div>

              <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="diff-cap">
                <table className="data-table stack-mobile">
                  <caption id="diff-cap">Side-by-side finding attribution between baseline and candidate</caption>
                  <thead>
                    <tr>
                      <th scope="col">Classification</th>
                      <th scope="col">Severity</th>
                      <th scope="col">Rule &amp; Title</th>
                      <th scope="col">Component</th>
                      <th scope="col">Attribution Rationale</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.items.map((item) => (
                      <tr key={item.fingerprint}>
                        <td data-label="Classification">
                          <StatusChip value={item.classification} />
                        </td>
                        <td data-label="Severity">
                          <StatusChip value={item.severity} />
                        </td>
                        <th scope="row">
                          <span className="mono xs muted">{item.ruleId}</span> · {item.title}
                        </th>
                        <td data-label="Component" className="mono xs">
                          {item.affectedComponent}
                        </td>
                        <td data-label="Rationale" className="small muted">
                          {item.rationale}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="card stack">
              <h2>Rule Coverage Comparability Matrix</h2>
              <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="cov-diff-cap">
                <table className="data-table stack-mobile">
                  <caption id="cov-diff-cap">Coverage status per rule across baseline and candidate</caption>
                  <thead>
                    <tr>
                      <th scope="col">Rule ID</th>
                      <th scope="col">Baseline Coverage</th>
                      <th scope="col">Candidate Coverage</th>
                      <th scope="col">Comparable</th>
                      <th scope="col">Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.coverageChanges.map((c) => (
                      <tr key={c.ruleId}>
                        <th scope="row" className="mono">
                          {c.ruleId}
                        </th>
                        <td data-label="Baseline">
                          <StatusChip value={c.baseStatus} />
                        </td>
                        <td data-label="Candidate">
                          <StatusChip value={c.candidateStatus} />
                        </td>
                        <td data-label="Comparable">{c.comparable ? 'Yes' : 'No'}</td>
                        <td data-label="Note" className="small muted">
                          {c.note}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}

export default function ComparePage() {
  return (
    <Suspense fallback={<div className="public-main">Loading release comparison…</div>}>
      <CompareInner />
    </Suspense>
  );
}
