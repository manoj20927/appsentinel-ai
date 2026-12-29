'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PublicHeader } from '@/components/PublicHeader';
import { apiFetch, ApiClientError } from '@/lib/api';

export default function SignupPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ organization: { id: string } }>('/v1/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ fullName, organizationName, email, password }),
      });
      router.push(`/app/${res.organization.id}/projects`);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.payload.message
          : 'Unable to create workspace. Confirm API is running.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PublicHeader />
      <main id="main-content" className="public-main" tabIndex={-1} style={{ maxWidth: 540 }}>
        <div className="card stack">
          <div>
            <h1>Create your AppSentinel AI workspace</h1>
            <p className="small muted" style={{ margin: '4px 0 0' }}>
              Starts on the capped Free Evaluation tier with hard spending limits enabled. No payment card required.
            </p>
          </div>

          {error && (
            <div role="alert" className="banner banner-danger">
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="stack">
            <div className="field">
              <label htmlFor="signup-name">Full name</label>
              <input
                id="signup-name"
                type="text"
                className="input"
                autoComplete="name"
                required
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="signup-org">Organization / Agency name</label>
              <input
                id="signup-org"
                type="text"
                className="input"
                autoComplete="organization"
                required
                minLength={2}
                value={organizationName}
                onChange={(e) => setOrganizationName(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="signup-email">Work email</label>
              <input
                id="signup-email"
                type="email"
                className="input"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="signup-password">Password</label>
              <span id="signup-pwd-hint" className="field-hint">
                Minimum 10 characters. Stored with per-user salted scrypt hashing.
              </span>
              <input
                id="signup-password"
                type="password"
                className="input"
                autoComplete="new-password"
                aria-describedby="signup-pwd-hint"
                required
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Provisioning workspace…' : 'Create Free Workspace'}
            </button>
          </form>

          <div className="small muted">
            Already have a workspace? <Link href="/login">Sign in</Link>
          </div>
        </div>
      </main>
    </>
  );
}
