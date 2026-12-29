'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import { ThemeSettingsControl } from '@/components/ThemeToggle';
import { apiFetch, ApiClientError, formatDateTime } from '@/lib/api';

interface MemberRow {
  userId: string;
  email: string;
  fullName: string;
  role: string;
  joinedAt: string;
}

interface AuditRow {
  id: string;
  actorEmail: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  correlationId: string;
  createdAt: string;
}

export default function OrgSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [mfaSecret, setMfaSecret] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPass, setNewPass] = useState('');
  const [newRole, setNewRole] = useState('developer');

  async function load() {
    try {
      const m = await apiFetch<MemberRow[]>(`/v1/organizations/${orgId}/members`);
      setMembers(m);
      const a = await apiFetch<AuditRow[]>(`/v1/organizations/${orgId}/audit`).catch(() => []);
      setAudit(a);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load settings.');
    }
  }

  useEffect(() => {
    void load();
  }, [orgId]);

  async function handleEnrollMfa() {
    setError(null);
    try {
      const res = await apiFetch<{ secret: string }>('/v1/auth/mfa/enroll', { method: 'POST' });
      setMfaSecret(res.secret);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'MFA enrollment failed.');
    }
  }

  async function handleVerifyMfa(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/v1/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify({ code: mfaCode }),
      });
      setMfaSecret(null);
      setMfaCode('');
      setNotice('TOTP MFA enabled and verified for your session.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Invalid TOTP code.');
    }
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/v1/organizations/${orgId}/members`, {
        method: 'POST',
        body: JSON.stringify({ email: newEmail, fullName: newName, password: newPass, role: newRole }),
      });
      setNewEmail('');
      setNewName('');
      setNewPass('');
      setNotice('Member added with least-privilege organization role.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to add member.');
    }
  }

  return (
    <AppShell orgId={orgId} pageTitle="Settings, RBAC & Audit Trail">
      <div className="stack" style={{ gap: 20 }}>
        <h1>Workspace Settings, Security &amp; Audit</h1>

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

        <div className="grid-2">
          <section className="card stack">
            <h2>Appearance</h2>
            <ThemeSettingsControl />
          </section>

          <section className="card stack">
            <h2>Multi-Factor Authentication (TOTP)</h2>
            <p className="small muted" style={{ margin: 0 }}>
              Recommended for organization owners and mandatory for internal staff operators.
            </p>
            {!mfaSecret ? (
              <div>
                <button type="button" className="btn btn-sm" onClick={handleEnrollMfa}>
                  Begin TOTP MFA Enrollment
                </button>
              </div>
            ) : (
              <form onSubmit={handleVerifyMfa} className="stack" style={{ gap: 10 }}>
                <div className="card-elevated small">
                  Add this Base32 secret to your authenticator app: <code className="mono">{mfaSecret}</code>
                </div>
                <div className="field">
                  <label htmlFor="mfa-verify-code">Enter 6-digit verification code</label>
                  <input
                    id="mfa-verify-code"
                    className="input mono"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn btn-primary btn-sm">
                  Verify &amp; Enable MFA
                </button>
              </form>
            )}
          </section>
        </div>

        <section className="card stack">
          <h2>Organization Members &amp; Roles</h2>
          <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="members-cap">
            <table className="data-table stack-mobile">
              <caption id="members-cap">Least-privilege workspace members</caption>
              <thead>
                <tr>
                  <th scope="col">Member</th>
                  <th scope="col">Email</th>
                  <th scope="col">Role</th>
                  <th scope="col">Joined</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.userId}>
                    <th scope="row">{m.fullName}</th>
                    <td data-label="Email" className="mono small">
                      {m.email}
                    </td>
                    <td data-label="Role" className="mono small">
                      {m.role}
                    </td>
                    <td data-label="Joined" className="small muted">
                      {formatDateTime(m.joinedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={handleAddMember} className="card-elevated stack" style={{ gap: 10 }}>
            <h3 className="small">Add Organization Member (Owner Only)</h3>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="mem-name">Full name</label>
                <input
                  id="mem-name"
                  className="input"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="mem-email">Email</label>
                <input
                  id="mem-email"
                  type="email"
                  className="input"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="mem-pass">Initial temporary password (min 10 chars)</label>
                <input
                  id="mem-pass"
                  type="password"
                  className="input"
                  minLength={10}
                  required
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="mem-role">Role</label>
                <select
                  id="mem-role"
                  className="select"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value)}
                >
                  <option value="developer">developer (upload/scan, no billing changes)</option>
                  <option value="security_reviewer">security_reviewer (triage, overrides, scopes)</option>
                  <option value="release_manager">release_manager (gates &amp; overrides)</option>
                  <option value="billing_admin">billing_admin (plans &amp; spending policy)</option>
                  <option value="viewer">viewer (read-only)</option>
                  <option value="owner">owner (full org administration)</option>
                </select>
              </div>
            </div>
            <div>
              <button type="submit" className="btn btn-primary btn-sm">
                Add Member
              </button>
            </div>
          </form>
        </section>

        <section className="card stack">
          <h2>Organization Audit Trail (Append-Only)</h2>
          {audit.length === 0 ? (
            <p className="small muted">Audit events are visible to owners, security reviewers, and billing admins.</p>
          ) : (
            <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="org-audit-cap">
              <table className="data-table stack-mobile">
                <caption id="org-audit-cap">Recent organization security and billing audit events</caption>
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
          )}
        </section>
      </div>
    </AppShell>
  );
}
