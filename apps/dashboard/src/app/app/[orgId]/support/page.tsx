'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import { StatusChip } from '@/components/StatusChip';
import { apiFetch, ApiClientError, formatDateTime } from '@/lib/api';

interface TicketItem {
  id: string;
  category: string;
  subject: string;
  descriptionRedacted: string;
  status: string;
  correlationId: string;
  diagnosticsBundle: Record<string, unknown> | null;
  createdAt: string;
}

export default function OrgSupportPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [category, setCategory] = useState('scan_result');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [attachDiag, setAttachDiag] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    try {
      const list = await apiFetch<TicketItem[]>(`/v1/organizations/${orgId}/support/tickets`);
      setTickets(list);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load support tickets.');
    }
  }

  useEffect(() => {
    void load();
  }, [orgId]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiFetch<TicketItem>(`/v1/organizations/${orgId}/support/tickets`, {
        method: 'POST',
        body: JSON.stringify({
          category,
          subject,
          description,
          attachSanitizedDiagnostics: attachDiag,
        }),
      });
      setSubject('');
      setDescription('');
      setNotice(`Support ticket created with correlation ID ${created.correlationId}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Failed to create support ticket.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell orgId={orgId} pageTitle="Customer Support">
      <div className="stack" style={{ gap: 20 }}>
        <div>
          <h1>Support &amp; Sanitized Diagnostics</h1>
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            Tickets are isolated to your organization. Diagnostic attachments never export APK binaries or raw secrets.
          </p>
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

        <div className="two-col">
          <form onSubmit={handleSubmit} className="card stack">
            <h2>Submit Support Ticket</h2>
            <div className="field">
              <label htmlFor="sup-cat">Category</label>
              <select
                id="sup-cat"
                className="select"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="scan_result">Scan result / coverage</option>
                <option value="billing">Billing &amp; subscription</option>
                <option value="runner">Worker / quarantine</option>
                <option value="security_privacy">Security &amp; privacy</option>
                <option value="general">General</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="sup-subj">Subject</label>
              <input
                id="sup-subj"
                className="input"
                required
                minLength={4}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary of the issue"
              />
            </div>
            <div className="field">
              <label htmlFor="sup-desc">Description</label>
              <span id="sup-desc-hint" className="field-hint">
                Do not paste real secrets or passwords. Server-side redaction runs automatically as defense in depth.
              </span>
              <textarea
                id="sup-desc"
                className="textarea"
                aria-describedby="sup-desc-hint"
                required
                minLength={10}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <label className="row small" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={attachDiag}
                onChange={(e) => setAttachDiag(e.target.checked)}
              />
              <span>Explicitly consent to attach sanitized metadata diagnostics bundle (no APKs, no secrets)</span>
            </label>
            <div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Submitting…' : 'Create Support Ticket'}
              </button>
            </div>
          </form>

          <section className="card stack">
            <h2>Organization Ticket History ({tickets.length})</h2>
            {tickets.length === 0 ? (
              <p className="small muted">No support tickets submitted yet.</p>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                {tickets.map((t) => (
                  <article key={t.id} className="card-elevated stack" style={{ gap: 6, padding: 12 }}>
                    <div className="row-between">
                      <strong>{t.subject}</strong>
                      <StatusChip value={t.status} />
                    </div>
                    <p className="small muted" style={{ margin: 0 }}>
                      {t.descriptionRedacted}
                    </p>
                    <div className="xs mono muted">
                      {t.category} · Correlation: {t.correlationId} · {formatDateTime(t.createdAt)}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
}
