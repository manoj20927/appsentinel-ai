'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Upload, XCircle } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusChip } from '@/components/StatusChip';
import { API_BASE, apiFetch, ApiClientError, formatBytes, formatDateTime } from '@/lib/api';

interface ScopeItem {
  id: string;
  environment: string;
  packageIdentifier: string;
  allowPrivateStaticAudit: boolean;
  expiresAt: string;
}

interface PreflightEstimate {
  allowed: boolean;
  estimatedMeters: { static_scans: number; artifact_bytes: number };
  denialCode: string | null;
  denialReason: string | null;
  uncertaintyNote: string;
}

interface RunEvent {
  eventType: string;
  state: string;
  message: string;
  createdAt: string;
}

const SKIPPABLE_RULES = [
  { id: 'AND-CFG-001', label: 'AND-CFG-001 (Debuggable flag — required for gate)' },
  { id: 'AND-NET-001', label: 'AND-NET-001 (Cleartext HTTP — required for gate)' },
  { id: 'AND-LOG-001', label: 'AND-LOG-001 (Sensitive logging callsite — optional)' },
];

export default function NewScanWizardPage() {
  const { orgId, projectId } = useParams<{ orgId: string; projectId: string }>();
  const [scopes, setScopes] = useState<ScopeItem[]>([]);
  const [selectedScopeId, setSelectedScopeId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [versionName, setVersionName] = useState('');
  const [buildNumber, setBuildNumber] = useState('');
  const [disabledRules, setDisabledRules] = useState<string[]>([]);
  const [estimate, setEstimate] = useState<PreflightEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [activeRun, setActiveRun] = useState<{
    runId: string;
    releaseId: string;
    status: string;
    events: RunEvent[];
  } | null>(null);

  useEffect(() => {
    apiFetch<ScopeItem[]>(`/v1/projects/${projectId}/scopes`)
      .then((list) => {
        setScopes(list);
        const preferred = list.find((s) => s.allowPrivateStaticAudit) ?? list[0];
        if (preferred) setSelectedScopeId(preferred.id);
      })
      .catch((err) => setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load scopes.'));
  }, [projectId]);

  useEffect(() => {
    const size = file?.size ?? 100_000;
    apiFetch<PreflightEstimate>(`/v1/organizations/${orgId}/billing/preflight-estimate`, {
      method: 'POST',
      body: JSON.stringify({ artifactSizeBytes: Math.max(1, size) }),
    })
      .then(setEstimate)
      .catch(() => setEstimate(null));
  }, [orgId, file]);

  function toggleDisabledRule(ruleId: string) {
    setDisabledRules((prev) =>
      prev.includes(ruleId) ? prev.filter((r) => r !== ruleId) : [...prev, ruleId],
    );
  }

  async function handleLaunch(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Select an authorized Android .apk file first.');
      return;
    }
    if (!selectedScopeId) {
      setError('Select a verified authorization scope first.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const sess = await apiFetch<{ artifactId: string }>(
        `/v1/projects/${projectId}/artifacts/upload-session`,
        {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            contentType: 'application/vnd.android.package-archive',
            expectedSizeBytes: file.size,
          }),
        },
      );

      const buf = await file.arrayBuffer();
      const upRes = await fetch(`${API_BASE}/v1/artifacts/${sess.artifactId}/upload`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: buf,
      });
      if (!upRes.ok) {
        throw new Error(`Artifact byte upload failed (HTTP ${upRes.status}).`);
      }

      await apiFetch(`/v1/artifacts/${sess.artifactId}/complete`, { method: 'POST' });

      const rel = await apiFetch<{ id: string }>(`/v1/projects/${projectId}/releases`, {
        method: 'POST',
        body: JSON.stringify({
          artifactId: sess.artifactId,
          versionName: versionName.trim() || undefined,
          buildNumber: buildNumber.trim() || undefined,
          environment: 'staging',
        }),
      });

      const run = await apiFetch<{ id: string; status: string; events: RunEvent[] }>(
        `/v1/releases/${rel.id}/runs`,
        {
          method: 'POST',
          body: JSON.stringify({
            scopeId: selectedScopeId,
            modules: ['android_static_audit'],
            disabledRuleIds: disabledRules,
          }),
        },
      );

      setActiveRun({
        runId: run.id,
        releaseId: rel.id,
        status: run.status,
        events: run.events ?? [],
      });

      // Subscribe to real SSE progress stream with polling fallback
      const es = new EventSource(`${API_BASE}/v1/runs/${run.id}/events`, { withCredentials: true });
      const terminal = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'REJECTED', 'CANCELLED']);
      es.onmessage = (msg) => {
        try {
          const evt = JSON.parse(msg.data) as RunEvent;
          setActiveRun((prev) => {
            if (!prev) return prev;
            const exists = prev.events.some((x) => x.eventType === evt.eventType && x.createdAt === evt.createdAt);
            return {
              ...prev,
              status: evt.state,
              events: exists ? prev.events : [...prev.events, evt],
            };
          });
          if (terminal.has(evt.state)) {
            es.close();
          }
        } catch {
          // ignore parse glitches
        }
      };
      es.onerror = () => {
        es.close();
        // Fallback single refresh
        apiFetch<{ status: string; events: RunEvent[] }>(`/v1/runs/${run.id}`)
          .then((fresh) =>
            setActiveRun((prev) => (prev ? { ...prev, status: fresh.status, events: fresh.events } : prev)),
          )
          .catch(() => undefined);
      };
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? `${err.payload.message}${err.payload.recommendedAction ? ` — ${err.payload.recommendedAction}` : ''}`
          : err instanceof Error
            ? err.message
            : 'Scan submission failed.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelRun() {
    if (!activeRun) return;
    try {
      const updated = await apiFetch<{ status: string; events: RunEvent[] }>(
        `/v1/runs/${activeRun.runId}/cancel`,
        { method: 'POST' },
      );
      setActiveRun((prev) => (prev ? { ...prev, status: updated.status, events: updated.events } : prev));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to cancel run.');
    }
  }

  const selectedScope = scopes.find((s) => s.id === selectedScopeId);
  const isTerminal = activeRun
    ? ['COMPLETED', 'PARTIAL', 'FAILED', 'REJECTED', 'CANCELLED'].includes(activeRun.status)
    : false;

  return (
    <AppShell orgId={orgId} projectId={projectId} pageTitle="New Android Static Scan">
      <div className="stack" style={{ gap: 20, maxWidth: 920 }}>
        <div>
          <h1>New Authorized Android APK Static Scan</h1>
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            Every run enforces Role, Target Scope, Plan Entitlement, Atomic Quota Reservation, and Archive Quarantine.
          </p>
        </div>

        {error && (
          <div role="alert" className="banner banner-danger">
            <span>{error}</span>
          </div>
        )}

        {activeRun ? (
          <section className="card stack" aria-live="polite">
            <div className="row-between">
              <div>
                <h2>Scan Run Progress</h2>
                <div className="xs mono muted">Run ID: {activeRun.runId}</div>
              </div>
              <StatusChip value={activeRun.status} />
            </div>

            {!isTerminal && (
              <div className="row-between card-elevated" style={{ padding: 12 }}>
                <span className="small">Isolated Python static worker running (no network, no DB credentials)…</span>
                <button type="button" className="btn btn-danger btn-sm" onClick={handleCancelRun}>
                  <XCircle size={14} aria-hidden="true" />
                  Cancel &amp; Release Quota
                </button>
              </div>
            )}

            <ol className="stack" style={{ paddingInlineStart: 20, margin: 0, gap: 8 }}>
              {activeRun.events.map((ev, i) => (
                <li key={`${ev.eventType}-${i}`} className="small">
                  <strong className="mono">{ev.state}</strong> — {ev.message}{' '}
                  <span className="xs muted">({formatDateTime(ev.createdAt)})</span>
                </li>
              ))}
            </ol>

            {isTerminal && (
              <div className="row">
                <Link
                  href={`/app/${orgId}/projects/${projectId}/releases/${activeRun.releaseId}`}
                  className="btn btn-primary"
                >
                  Open Release Findings, Coverage &amp; Gate
                </Link>
                <button type="button" className="btn" onClick={() => setActiveRun(null)}>
                  Scan Another Build
                </button>
              </div>
            )}
          </section>
        ) : (
          <form onSubmit={handleLaunch} className="stack" style={{ gap: 18 }}>
            <section className="card stack">
              <h2>Step 1 · Select Verified Authorization Scope</h2>
              {scopes.length === 0 ? (
                <div className="banner banner-warning">
                  <span>
                    No scope found for this project.{' '}
                    <Link href={`/app/${orgId}/projects/${projectId}`}>Create an authorized scope first</Link>.
                  </span>
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="scan-scope">Target scope</label>
                  <select
                    id="scan-scope"
                    className="select"
                    value={selectedScopeId}
                    onChange={(e) => setSelectedScopeId(e.target.value)}
                  >
                    {scopes.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.environment} · {s.packageIdentifier} ·{' '}
                        {s.allowPrivateStaticAudit ? 'Private Static Allowed' : 'Public Insight Only (Blocked)'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {selectedScope && !selectedScope.allowPrivateStaticAudit && (
                <div className="banner banner-warning">
                  <span>
                    <strong>Boundary Enforcement:</strong> Public insight scopes cannot trigger private APK security
                    audits. Submitting with this scope will be rejected by the backend policy gate.
                  </span>
                </div>
              )}
            </section>

            <section className="card stack">
              <h2>Step 2 · Upload Authorized Android APK</h2>
              <div className="field">
                <label htmlFor="apk-file">Android package (.apk)</label>
                <span id="apk-hint" className="field-hint">
                  Validated in quarantine for ZIP magic, zip-slip path traversal, symlinks, and decompression bombs.
                  Tip: test fixtures live in <code className="mono">packages/test-fixtures/generated/</code>.
                </span>
                <input
                  id="apk-file"
                  type="file"
                  accept=".apk,application/vnd.android.package-archive"
                  className="input"
                  aria-describedby="apk-hint"
                  required
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </div>

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="rel-ver">Release version label (optional — parsed from manifest if omitted)</label>
                  <input
                    id="rel-ver"
                    className="input mono"
                    placeholder="1.1.0"
                    value={versionName}
                    onChange={(e) => setVersionName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="rel-build">Build number (optional)</label>
                  <input
                    id="rel-build"
                    className="input mono"
                    placeholder="102"
                    value={buildNumber}
                    onChange={(e) => setBuildNumber(e.target.value)}
                  />
                </div>
              </div>

              <fieldset style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                <legend className="small" style={{ fontWeight: 700, padding: '0 6px' }}>
                  Optional: Skip Specific Rules (Demonstrates Honest Coverage &amp; INCOMPLETE Gate)
                </legend>
                <div className="stack" style={{ gap: 6 }}>
                  {SKIPPABLE_RULES.map((r) => (
                    <label key={r.id} className="row small" style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={disabledRules.includes(r.id)}
                        onChange={() => toggleDisabledRule(r.id)}
                      />
                      <span>{r.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </section>

            <section className="card stack">
              <h2>Step 3 · Preflight Quota &amp; Cost Estimate</h2>
              {estimate ? (
                <div className={`banner ${estimate.allowed ? 'banner-info' : 'banner-danger'}`}>
                  <div className="stack" style={{ gap: 4 }}>
                    <div>
                      <strong>Estimated usage:</strong>{' '}
                      <span className="mono">
                        {estimate.estimatedMeters.static_scans} static scan ·{' '}
                        {formatBytes(estimate.estimatedMeters.artifact_bytes)}
                      </span>{' '}
                      · <strong>Extra overage charge: ₹0 (hard-capped)</strong>
                    </div>
                    {!estimate.allowed && (
                      <div>
                        <strong>Blocked ({estimate.denialCode}):</strong> {estimate.denialReason}{' '}
                        <Link href={`/app/${orgId}/billing`}>Open Billing &amp; Plans</Link>
                      </div>
                    )}
                    <div className="xs muted">{estimate.uncertaintyNote}</div>
                  </div>
                </div>
              ) : (
                <p className="small muted">Calculating preflight quota estimate…</p>
              )}

              <div className="row">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting || !file || !selectedScopeId || (estimate !== null && !estimate.allowed)}
                >
                  <Upload size={16} aria-hidden="true" />
                  {submitting ? 'Uploading to Quarantine & Starting Worker…' : 'Confirm Scope, Reserve Quota & Start Scan'}
                </button>
                <Link href={`/app/${orgId}/projects/${projectId}`} className="btn">
                  Cancel
                </Link>
              </div>
            </section>
          </form>
        )}
      </div>
    </AppShell>
  );
}
