'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowRight, Plus } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusChip } from '@/components/StatusChip';
import { apiFetch, ApiClientError, formatDateTime } from '@/lib/api';

interface ProjectItem {
  id: string;
  name: string;
  platform: string;
  framework: string;
  packageIdentifier: string;
  defaultEnvironment: string;
  createdAt: string;
  latestRelease: { id: string; versionName: string; buildNumber: string } | null;
  latestRun: { id: string; status: string; createdAt: string } | null;
}

export default function OrgProjectsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [packageIdentifier, setPackageIdentifier] = useState('');
  const [framework, setFramework] = useState('flutter');
  const [defaultEnvironment, setDefaultEnvironment] = useState('staging');
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<ProjectItem[]>(`/v1/organizations/${orgId}/projects`);
      setProjects(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Unable to load projects.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [orgId]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/v1/organizations/${orgId}/projects`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          platform: 'android',
          framework,
          packageIdentifier,
          defaultEnvironment,
        }),
      });
      setName('');
      setPackageIdentifier('');
      setShowCreate(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.payload.message : 'Could not create project.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell orgId={orgId} pageTitle="Projects">
      <div className="stack" style={{ gap: 20 }}>
        <div className="row-between">
          <div>
            <h1>Authorized Mobile Projects</h1>
            <p className="small muted" style={{ margin: '4px 0 0' }}>
              Each project binds a reverse-DNS package identifier to explicit expiring authorization scopes.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate((v) => !v)}>
            <Plus size={16} aria-hidden="true" />
            {showCreate ? 'Close Form' : 'New Project'}
          </button>
        </div>

        {error && (
          <div role="alert" className="banner banner-danger">
            <span>{error}</span>
          </div>
        )}

        {showCreate && (
          <form onSubmit={handleCreate} className="card stack">
            <h2>Register Authorized Android Project</h2>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="proj-name">Project name</label>
                <input
                  id="proj-name"
                  className="input"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="FieldWork Ops Mobile"
                />
              </div>
              <div className="field">
                <label htmlFor="proj-pkg">Android Package Identifier</label>
                <input
                  id="proj-pkg"
                  className="input mono"
                  required
                  pattern="^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$"
                  value={packageIdentifier}
                  onChange={(e) => setPackageIdentifier(e.target.value)}
                  placeholder="com.acme.fieldwork.pilot"
                />
              </div>
              <div className="field">
                <label htmlFor="proj-fw">Framework</label>
                <select
                  id="proj-fw"
                  className="select"
                  value={framework}
                  onChange={(e) => setFramework(e.target.value)}
                >
                  <option value="flutter">Flutter</option>
                  <option value="native_android">Native Android (Kotlin/Java)</option>
                  <option value="react_native">React Native</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="proj-env">Default environment</label>
                <select
                  id="proj-env"
                  className="select"
                  value={defaultEnvironment}
                  onChange={(e) => setDefaultEnvironment(e.target.value)}
                >
                  <option value="staging">Staging</option>
                  <option value="development">Development</option>
                  <option value="public_insight">Public Listing Insight (Read-Only)</option>
                </select>
              </div>
            </div>
            <div className="row">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Creating…' : 'Create Project'}
              </button>
              <button type="button" className="btn" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {loading ? (
          <div className="card muted">Loading workspace projects…</div>
        ) : projects.length === 0 ? (
          <div className="card stack">
            <h2>No projects registered yet</h2>
            <p className="small muted" style={{ margin: 0 }}>
              Create your first authorized Android project to configure a testing scope and upload an APK for static
              analysis. No fabricated metrics are shown before a real scan runs.
            </p>
            <div>
              <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
                <Plus size={16} aria-hidden="true" />
                Register First Project
              </button>
            </div>
          </div>
        ) : (
          <div className="grid-2">
            {projects.map((p) => (
              <article key={p.id} className="card stack" style={{ gap: 12 }}>
                <div className="row-between">
                  <div>
                    <h2 style={{ fontSize: '1.1rem' }}>{p.name}</h2>
                    <div className="xs mono muted">{p.packageIdentifier}</div>
                  </div>
                  {p.latestRun ? (
                    <StatusChip value={p.latestRun.status} />
                  ) : (
                    <span className="chip chip-neutral">No scans yet</span>
                  )}
                </div>

                <div className="row small muted">
                  <span>Platform: {p.platform}</span>
                  <span>·</span>
                  <span>Framework: {p.framework}</span>
                  <span>·</span>
                  <span>Env: {p.defaultEnvironment}</span>
                </div>

                <div className="card-elevated small" style={{ padding: 10 }}>
                  {p.latestRelease ? (
                    <div>
                      Latest release: <strong className="mono">{p.latestRelease.versionName}</strong> (build{' '}
                      <span className="mono">{p.latestRelease.buildNumber}</span>) · Last run{' '}
                      {formatDateTime(p.latestRun?.createdAt)}
                    </div>
                  ) : (
                    <div className="muted">No releases uploaded yet.</div>
                  )}
                </div>

                <div className="row">
                  <Link href={`/app/${orgId}/projects/${p.id}`} className="btn btn-primary btn-sm">
                    Open Overview
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                  <Link href={`/app/${orgId}/projects/${p.id}/scans/new`} className="btn btn-sm">
                    New Scan
                  </Link>
                  <Link href={`/app/${orgId}/projects/${p.id}/compare`} className="btn btn-ghost btn-sm">
                    Compare
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
