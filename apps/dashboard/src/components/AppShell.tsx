'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  CreditCard,
  FolderKanban,
  GitCompare,
  LifeBuoy,
  LogOut,
  Menu,
  PlayCircle,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';
import { apiFetch } from '@/lib/api';

export interface SessionInfo {
  user: {
    id: string;
    email: string;
    fullName: string;
    staffRole: string | null;
    mfaEnabled: boolean;
    mfaVerified: boolean;
  };
  memberships: Array<{
    organizationId: string;
    organizationName: string;
    organizationSlug: string;
    role: string;
  }>;
}

export function AppShell({
  orgId,
  projectId,
  pageTitle,
  children,
}: {
  orgId: string;
  projectId?: string;
  pageTitle: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const drawerRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    apiFetch<SessionInfo>('/v1/auth/me')
      .then(setSession)
      .catch(() => {
        router.push('/login');
      });
  }, [router]);

  const currentOrg = session?.memberships.find((m) => m.organizationId === orgId);

  const navItems = [
    { href: `/app/${orgId}/projects`, label: 'Projects', icon: FolderKanban },
    ...(projectId
      ? [
          { href: `/app/${orgId}/projects/${projectId}`, label: 'Project Overview', icon: ShieldCheck },
          { href: `/app/${orgId}/projects/${projectId}/scans/new`, label: 'New Static Scan', icon: PlayCircle },
          { href: `/app/${orgId}/projects/${projectId}/compare`, label: 'Compare Releases', icon: GitCompare },
        ]
      : []),
    { href: `/app/${orgId}/billing`, label: 'Billing & Spend', icon: CreditCard },
    { href: `/app/${orgId}/support`, label: 'Support', icon: LifeBuoy },
    { href: `/app/${orgId}/settings`, label: 'Settings & Audit', icon: Settings },
  ];

  async function handleLogout() {
    await apiFetch('/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.push('/login');
  }

  const navMarkup = (
    <>
      <Link
        href="/"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          textDecoration: 'none',
          color: 'var(--text)',
          fontWeight: 700,
          padding: '4px 6px',
        }}
      >
        <BrandMark size={24} />
        <span>AppSentinel AI</span>
      </Link>

      <div className="card-elevated" style={{ padding: 10 }}>
        <div className="xs muted">Workspace</div>
        <div style={{ fontWeight: 700, fontSize: '0.9rem', wordBreak: 'break-word' }}>
          {currentOrg?.organizationName ?? 'Loading…'}
        </div>
        {currentOrg && (
          <div className="xs muted" style={{ marginTop: 2 }}>
            Role: <span className="mono">{currentOrg.role}</span>
          </div>
        )}
      </div>

      <nav aria-label="Workspace">
        <ul className="nav-list">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className="nav-link"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => drawerRef.current?.close()}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div style={{ marginTop: 'auto', display: 'grid', gap: 8 }}>
        <div className="card-elevated xs muted" style={{ padding: 10 }}>
          <strong>Sandbox Billing</strong>
          <div>Test mode only. Planned P1/P2 modules stay disabled until ready.</div>
        </div>
        {session?.user.staffRole && (
          <Link href="/admin" className="btn btn-sm">
            Internal Operator Console
          </Link>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={handleLogout}>
          <LogOut size={15} aria-hidden="true" />
          Sign out
        </button>
      </div>
    </>
  );

  return (
    <div className="shell">
      <aside className="shell-sidebar" aria-label="Primary sidebar">
        {navMarkup}
      </aside>

      <dialog
        ref={drawerRef}
        className="nav-drawer"
        aria-label="Workspace navigation drawer"
        onClick={(e) => {
          if (e.target === drawerRef.current) drawerRef.current?.close();
        }}
      >
        <div className="nav-drawer-sheet">
          <div className="row-between">
            <span style={{ fontWeight: 700 }}>Menu</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="Close navigation menu"
              autoFocus
              onClick={() => drawerRef.current?.close()}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {navMarkup}
        </div>
      </dialog>

      <div className="shell-main-wrap">
        <header className="shell-topbar">
          <div className="row">
            <button
              type="button"
              className="btn btn-ghost btn-sm mobile-menu-btn"
              aria-label="Open navigation menu"
              onClick={() => drawerRef.current?.showModal()}
            >
              <Menu size={18} aria-hidden="true" />
            </button>
            <div style={{ fontWeight: 700 }}>{pageTitle}</div>
            {currentOrg?.organizationName.startsWith('Synthetic Demo') && (
              <span className="chip chip-info">Synthetic Demo Workspace</span>
            )}
          </div>
          <div className="row">
            <Link href="/docs" className="btn btn-ghost btn-sm">
              Docs
            </Link>
            <ThemeToggle />
            {session && (
              <span className="xs muted mono" title={session.user.email}>
                {session.user.email}
              </span>
            )}
          </div>
        </header>

        <main id="main-content" className="shell-content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
