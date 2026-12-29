'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Download, ShieldAlert } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusChip } from '@/components/StatusChip';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { API_BASE, apiFetch, ApiClientError, formatDateTime } from '@/lib/api';

interface FindingRow {
  id: string;
  runId: string;
  ruleId: string;
  ruleVersion: string;
  category: string;
  standardControlRefs: string[];
  severity: string;
  confidence: string;
  status: string;
  title: string;
  summary: string;
  affectedComponent: string;
  sourceLocation: string | null;
  expectedBehavior: string;
  observedBehavior: string;
  evidenceRedacted: string;
  remediation: string;
  impactRationale: string;
  fingerprint: string;
  statusReason: string | null;
}

interface CoverageRow {
  ruleId: string;
  ruleVersion: string;
  status: string;
  reason: string | null;
}

interface GatePayload {
  releaseId: string;
  versionName: string;
  computedDecision: string;
  effectiveDecision: string;
  overrideActive: boolean;
  override: { decision: string; reason: string; approvedByEmail: string; expiresAt: string } | null;
  reasons: string[];
  missingRequiredRuleIds: string[];
  coverageSummary: {
    executedPass: number;
    executedFail: number;
    skipped: number;
    unsupported: number;
    error: number;
    total: number;
  };
  disclaimer: string;
}

interface RunDetail {
  id: string;
  status: string;
  scannerName: string | null;
  scannerVersion: string | null;
  rulesetVersion: string | null;
  rulesetDigestSha256: string | null;
  metadata: {
    sha256: string;
    packageName: string | null;
    versionName: string | null;
    versionCode: string | null;
    minSdkVersion: number | null;
    targetSdkVersion: number | null;
    detectedFacts: string[];
    frameworkClues: string[];
    dependencies: Array<{ name: string; version: string; sourceEntry: string }>;
  } | null;
  limitations: string[];
}

export default function ReleaseDetailPage() {
  const { orgId, projectId, releaseId } = useParams<{
    orgId: string;
    projectId: string;
    releaseId: string;
  }>();

  const [tab, setTab] = useState<'findings' | 'coverage' | 'facts'>('findings');
  const [gate, setGate] = useState<GatePayload | null>(null);
  const [findings, setFindings] = useState<FindingRow[]>([]);
  const [selectedFinding, setSelectedFinding] = useState<FindingRow | null>(null);
  const [coverage, setCoverage] = useState<CoverageRow[]>([]);
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);
  const [severityFilter, setSeverityFilter] = useState('all');
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideDecision, setOverrideDecision] = useState<'REVIEW' | 'PASS_WITHIN_TESTED_SCOPE'>('REVIEW');
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideBusy, setOverrideBusy] = useState(false);

  async function loadAll() {
    setError(null);
    try {
      const [g, fList, projectRuns] = await Promise.all([
        apiFetch<GatePayload>(`/v1/releases/${releaseId}/gate`),
        apiFetch<FindingRow[]>(`/v1/releases/${releaseId}/findings`),
        apiFetch<Array<{ id: string; releaseId: string }>>(`/v1/projects/${projectId}/runs`),
      ]);
      setGate(g);
      setFindings(fList);
      if (fList.length > 0 && !selectedFinding) setSelectedFinding(fList[0]);

      const latestRunRef = projectRuns.find((r) => r.releaseId === releaseId);
      if (latestRunRef) {
        const [rDet, cov] = await Promise.all([
          apiFetch<RunDetail>(`/v1/runs/${latestRunRef.id}`),
          apiFetch<CoverageRow[]>(`/v1/runs/${latestRunRef.id}/coverage`),
        ]);
        setRunDetail(rDet);
        setCoverage(cov);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load release details.');
    }
  }

  useEffect(() => {
    void loadAll();
  }, [releaseId, projectId]);

  async function handleTriage(findingId: string, nextStatus: string) {
    setError(null);
    setStatusMsg(null);
    try {
      const reason =
        nextStatus === 'accepted_risk' || nextStatus === 'false_positive'
          ? 'Reviewed by authorized security reviewer within staging scope.'
          : undefined;
      const updated = await apiFetch<FindingRow>(`/v1/findings/${findingId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus, reason }),
      });
      setSelectedFinding(updated);
      setStatusMsg(`Finding status updated to ${updated.status} and recorded in audit log.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Failed to update finding status.');
    }
  }

  async function handleOverrideConfirm() {
    if (overrideReason.trim().length < 12) {
      setError('Override justification must be at least 12 characters.');
      return;
    }
    setOverrideBusy(true);
    setError(null);
    try {
      const expiresAt = new Date(Date.now() + 14 * 86_400_000).toISOString();
      await apiFetch(`/v1/releases/${releaseId}/gate/override`, {
        method: 'POST',
        body: JSON.stringify({
          decision: overrideDecision,
          reason: overrideReason.trim(),
          expiresAt,
        }),
      });
      setOverrideOpen(false);
      setOverrideReason('');
      setStatusMsg('Audited release gate override applied.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Override failed.');
    } finally {
      setOverrideBusy(false);
    }
  }

  const filteredFindings =
    severityFilter === 'all' ? findings : findings.filter((f) => f.severity === severityFilter);

  return (
    <AppShell orgId={orgId} projectId={projectId} pageTitle={`Release ${gate?.versionName ?? ''} · Audit Report`}>
      <div className="stack" style={{ gap: 20 }}>
        <div className="row-between">
          <div>
            <h1>Release {gate?.versionName ?? 'Audit'} — Findings &amp; Policy Gate</h1>
            <div className="xs muted mono" style={{ marginTop: 4 }}>
              Release ID: {releaseId}
              {runDetail?.rulesetVersion ? ` · Ruleset v${runDetail.rulesetVersion}` : ''}
            </div>
          </div>

          <div className="row">
            <a
              href={`${API_BASE}/v1/releases/${releaseId}/report?format=html`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              <Download size={14} aria-hidden="true" />
              Export HTML Report
            </a>
            <a
              href={`${API_BASE}/v1/releases/${releaseId}/report?format=json`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              <Download size={14} aria-hidden="true" />
              Export JSON
            </a>
            <button type="button" className="btn btn-sm" onClick={() => setOverrideOpen(true)}>
              <ShieldAlert size={14} aria-hidden="true" />
              Audited Override
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="banner banner-danger">
            <span>{error}</span>
          </div>
        )}
        {statusMsg && (
          <div role="status" className="banner banner-success">
            <span>{statusMsg}</span>
          </div>
        )}

        {gate && (
          <section className="card stack" aria-label="Release Policy Gate">
            <div className="row-between">
              <div className="row">
                <strong>Effective Gate Decision:</strong>
                <StatusChip value={gate.effectiveDecision} />
                {gate.overrideActive && (
                  <span className="xs muted">
                    (Computed: <code className="mono">{gate.computedDecision}</code>)
                  </span>
                )}
              </div>
              <div className="small tabular muted">
                Coverage executed:{' '}
                <strong>
                  {gate.coverageSummary.executedPass + gate.coverageSummary.executedFail} /{' '}
                  {gate.coverageSummary.total}
                </strong>{' '}
                (skipped: {gate.coverageSummary.skipped}, unsupported: {gate.coverageSummary.unsupported}, error:{' '}
                {gate.coverageSummary.error})
              </div>
            </div>

            <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
              {gate.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
            <p className="xs muted" style={{ margin: 0 }}>
              {gate.disclaimer}
            </p>
          </section>
        )}

        <div className="tablist" role="tablist" aria-label="Release report sections">
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === 'findings'}
            onClick={() => setTab('findings')}
          >
            Findings ({findings.length})
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === 'coverage'}
            onClick={() => setTab('coverage')}
          >
            Rule Coverage ({coverage.length})
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === 'facts'}
            onClick={() => setTab('facts')}
          >
            Artifact Facts, Clues &amp; Limitations
          </button>
        </div>

        {tab === 'findings' && (
          <div className="two-col">
            <section className="card stack">
              <div className="row-between">
                <h2>Findings Inbox</h2>
                <div className="row">
                  <label htmlFor="sev-filter" className="xs muted">
                    Severity:
                  </label>
                  <select
                    id="sev-filter"
                    className="select"
                    style={{ width: 'auto', minBlockSize: 32, padding: '4px 10px' }}
                    value={severityFilter}
                    onChange={(e) => setSeverityFilter(e.target.value)}
                  >
                    <option value="all">All ({findings.length})</option>
                    <option value="critical">Critical</option>
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                    <option value="info">Info</option>
                  </select>
                </div>
              </div>

              {filteredFindings.length === 0 ? (
                <p className="small muted">No findings match the current filter within executed static rules.</p>
              ) : (
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="findings-cap">
                  <table className="data-table stack-mobile">
                    <caption id="findings-cap">Redacted static security findings</caption>
                    <thead>
                      <tr>
                        <th scope="col">Severity</th>
                        <th scope="col">Rule &amp; Title</th>
                        <th scope="col">Confidence</th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredFindings.map((f) => (
                        <tr
                          key={f.id}
                          style={{
                            cursor: 'pointer',
                            background: selectedFinding?.id === f.id ? 'var(--primary-soft)' : undefined,
                          }}
                          onClick={() => setSelectedFinding(f)}
                        >
                          <td data-label="Severity">
                            <StatusChip value={f.severity} />
                          </td>
                          <th scope="row">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ padding: 0, textAlign: 'left', justifyContent: 'flex-start' }}
                              onClick={() => setSelectedFinding(f)}
                            >
                              <span>
                                <span className="mono xs muted">{f.ruleId}</span> · {f.title}
                              </span>
                            </button>
                          </th>
                          <td data-label="Confidence" className="small">
                            {f.confidence}
                          </td>
                          <td data-label="Status">
                            <StatusChip value={f.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="card stack" aria-label="Selected finding evidence">
              {selectedFinding ? (
                <>
                  <div className="row-between">
                    <StatusChip value={selectedFinding.severity} />
                    <span className="xs mono muted">
                      {selectedFinding.ruleId} v{selectedFinding.ruleVersion} · {selectedFinding.confidence}
                    </span>
                  </div>
                  <h2>{selectedFinding.title}</h2>
                  <p className="small" style={{ margin: 0 }}>
                    {selectedFinding.summary}
                  </p>

                  <div className="row">
                    {selectedFinding.standardControlRefs.map((ref) => (
                      <span key={ref} className="chip chip-neutral mono">
                        {ref}
                      </span>
                    ))}
                  </div>

                  <div className="stack" style={{ gap: 8 }}>
                    <div className="small">
                      <strong>Affected component:</strong>{' '}
                      <code className="mono">{selectedFinding.affectedComponent}</code>
                    </div>
                    <div className="small">
                      <strong>Expected:</strong> {selectedFinding.expectedBehavior}
                    </div>
                    <div className="small">
                      <strong>Observed:</strong> {selectedFinding.observedBehavior}
                    </div>
                    <div>
                      <div className="xs muted" style={{ fontWeight: 700, marginBottom: 4 }}>
                        Redacted Evidence (Raw secrets are never stored or revealable)
                      </div>
                      <pre className="code-block">{selectedFinding.evidenceRedacted}</pre>
                    </div>
                    <div className="small">
                      <strong>Remediation:</strong> {selectedFinding.remediation}
                    </div>
                    <div className="xs muted mono">Fingerprint: {selectedFinding.fingerprint}</div>
                  </div>

                  <div className="row" style={{ paddingTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleTriage(selectedFinding.id, 'triaged')}
                    >
                      Mark Triaged
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleTriage(selectedFinding.id, 'accepted_risk')}
                    >
                      Accept Risk (Reviewer)
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleTriage(selectedFinding.id, 'false_positive')}
                    >
                      False Positive (Reviewer)
                    </button>
                  </div>
                </>
              ) : (
                <p className="small muted">Select a finding to inspect its redacted evidence and remediation.</p>
              )}
            </section>
          </div>
        )}

        {tab === 'coverage' && (
          <section className="card stack">
            <h2>Per-Rule Execution Coverage</h2>
            <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="cov-cap">
              <table className="data-table stack-mobile">
                <caption id="cov-cap">Explicit coverage status for every rule in ruleset</caption>
                <thead>
                  <tr>
                    <th scope="col">Rule ID</th>
                    <th scope="col">Version</th>
                    <th scope="col">Coverage Status</th>
                    <th scope="col">Detail / Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {coverage.map((c) => (
                    <tr key={c.ruleId}>
                      <th scope="row" className="mono">
                        {c.ruleId}
                      </th>
                      <td data-label="Version" className="mono">
                        v{c.ruleVersion}
                      </td>
                      <td data-label="Status">
                        <StatusChip value={c.status} />
                      </td>
                      <td data-label="Detail" className="small muted">
                        {c.reason ?? 'Executed cleanly.'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'facts' && runDetail && (
          <div className="grid-2">
            <section className="card stack">
              <h2>Detected Binary Facts</h2>
              {runDetail.metadata ? (
                <>
                  <div className="small mono">SHA-256: {runDetail.metadata.sha256}</div>
                  <div className="small">
                    Package: <code className="mono">{runDetail.metadata.packageName ?? 'unavailable'}</code> · SDK{' '}
                    {runDetail.metadata.minSdkVersion ?? '?'} → {runDetail.metadata.targetSdkVersion ?? '?'}
                  </div>
                  <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
                    {runDetail.metadata.detectedFacts.map((f, idx) => (
                      <li key={idx}>{f}</li>
                    ))}
                  </ul>
                  <h3>Framework Clues (Heuristic — Separate from Facts)</h3>
                  <ul className="small muted" style={{ margin: 0, paddingInlineStart: 18 }}>
                    {runDetail.metadata.frameworkClues.length > 0 ? (
                      runDetail.metadata.frameworkClues.map((c, idx) => <li key={idx}>{c}</li>)
                    ) : (
                      <li>No framework-specific native library clues observed.</li>
                    )}
                  </ul>
                </>
              ) : (
                <p className="small muted">Metadata unavailable for this run state ({runDetail.status}).</p>
              )}
            </section>

            <section className="card stack">
              <h2>Scanner Provenance &amp; Scope Limitations</h2>
              <div className="small mono">
                Scanner: {runDetail.scannerName ?? '—'} v{runDetail.scannerVersion ?? '—'}
              </div>
              <div className="xs mono muted">
                Ruleset SHA-256: {runDetail.rulesetDigestSha256 ?? '—'}
              </div>
              <ul className="small muted" style={{ margin: 0, paddingInlineStart: 18 }}>
                {runDetail.limitations.map((l, idx) => (
                  <li key={idx}>{l}</li>
                ))}
              </ul>
              <div>
                <Link href={`/app/${orgId}/projects/${projectId}/compare`} className="btn btn-sm">
                  Compare Against Another Release
                </Link>
              </div>
            </section>
          </div>
        )}

        <ConfirmDialog
          open={overrideOpen}
          title="Apply Audited Release Gate Override"
          confirmLabel="Apply Override"
          confirmVariant="danger"
          busy={overrideBusy}
          onConfirm={handleOverrideConfirm}
          onClose={() => setOverrideOpen(false)}
        >
          <p className="small muted" style={{ margin: 0 }}>
            Overrides require <code className="mono">owner</code>, <code className="mono">release_manager</code>, or{' '}
            <code className="mono">security_reviewer</code> privileges, expire after 14 days, and are recorded permanently
            in the audit trail.
          </p>
          <div className="field">
            <label htmlFor="ov-decision">Override decision</label>
            <select
              id="ov-decision"
              className="select"
              value={overrideDecision}
              onChange={(e) => setOverrideDecision(e.target.value as 'REVIEW' | 'PASS_WITHIN_TESTED_SCOPE')}
            >
              <option value="REVIEW">REVIEW (Allow staging promotion under review)</option>
              <option value="PASS_WITHIN_TESTED_SCOPE">PASS_WITHIN_TESTED_SCOPE (Documented waiver)</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ov-reason">Audit justification (min 12 chars)</label>
            <textarea
              id="ov-reason"
              className="textarea"
              required
              minLength={12}
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Explain compensating controls, ticket reference, and scope of waiver."
            />
          </div>
        </ConfirmDialog>
      </div>
    </AppShell>
  );
}
