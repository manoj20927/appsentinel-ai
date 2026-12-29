'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PublicHeader } from '@/components/PublicHeader';
import { apiFetch, ApiClientError } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [mfaPrompt, setMfaPrompt] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [seedInfo, setSeedInfo] = useState<{
    customerLogin: { email: string; password: string };
    operatorLogin: { email: string; password: string; currentTotpCode: string | null };
  } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{
        user: { staffRole: string | null };
        memberships: Array<{ organizationId: string }>;
      }>('/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          totpCode: totpCode.trim() ? totpCode.trim() : undefined,
        }),
      });
      if (res.user.staffRole && res.memberships.length === 0) {
        router.push('/admin');
      } else if (res.memberships[0]) {
        router.push(`/app/${res.memberships[0].organizationId}/projects`);
      } else {
        router.push('/app');
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.payload.code === 'MFA_REQUIRED') {
          setMfaPrompt(true);
        }
        setError(err.payload.message);
      } else {
        setError('Unable to sign in. Confirm the API server is running.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function seedLocalDemo() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{
        organizationId: string;
        projectId: string | null;
        customerLogin: { email: string; password: string };
        operatorLogin: { email: string; password: string; currentTotpCode: string | null };
      }>('/v1/dev/seed-pilot', { method: 'POST' });
      setSeedInfo({
        customerLogin: res.customerLogin,
        operatorLogin: res.operatorLogin,
      });
      setEmail(res.operatorLogin.email);
      setPassword(res.operatorLogin.password);
      if (res.operatorLogin.currentTotpCode) {
        setTotpCode(res.operatorLogin.currentTotpCode);
        setMfaPrompt(true);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Seeding failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PublicHeader />
      <main id="main-content" className="public-main" tabIndex={-1} style={{ maxWidth: 520 }}>
        <div className="card stack">
          <div>
            <h1>Sign in to AppSentinel AI</h1>
            <p className="small muted" style={{ margin: '4px 0 0' }}>
              Access your organization workspace or MFA-protected internal operator console.
            </p>
          </div>

          {error && (
            <div role="alert" className="banner banner-danger">
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="stack">
            <div className="field">
              <label htmlFor="login-email">Work email</label>
              <input
                id="login-email"
                type="email"
                className="input"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="login-password">Password</label>
              <input
                id="login-password"
                type="password"
                className="input"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            {(mfaPrompt || totpCode) && (
              <div className="field">
                <label htmlFor="login-totp">6-digit TOTP MFA code</label>
                <span id="totp-hint" className="field-hint">
                  Required for MFA-enabled accounts and all internal operator console sessions.
                </span>
                <input
                  id="login-totp"
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  maxLength={6}
                  className="input mono"
                  autoComplete="one-time-code"
                  aria-describedby="totp-hint"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                />
              </div>
            )}

            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          <div className="row-between small">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setMfaPrompt((v) => !v)}
            >
              {mfaPrompt ? 'Hide MFA field' : 'Have an MFA code?'}
            </button>
            <Link href="/signup">Need a workspace? Create one</Link>
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: '4px 0' }} />

          <div className="stack" style={{ gap: 8 }}>
            <div className="xs muted">
              <strong>Local Development Sandbox Helper:</strong> seed synthetic pilot data and prefill the
              MFA-enabled internal operator account to inspect <code className="mono">/admin</code>.
            </div>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={seedLocalDemo}>
              Seed Synthetic Pilot &amp; Prefill Operator MFA Login
            </button>
            {seedInfo && (
              <div className="card-elevated xs mono" style={{ padding: 10 }}>
                <div>Customer: {seedInfo.customerLogin.email} / {seedInfo.customerLogin.password}</div>
                <div>
                  Operator (MFA): {seedInfo.operatorLogin.email} / {seedInfo.operatorLogin.password} / TOTP:{' '}
                  {seedInfo.operatorLogin.currentTotpCode}
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </>
  );
}
