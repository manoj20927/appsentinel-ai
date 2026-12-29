'use client';

import React from 'react';
import Link from 'next/link';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';

export function PublicHeader() {
  return (
    <header className="public-header">
      <div className="public-header-inner">
        <Link
          href="/"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            textDecoration: 'none',
            color: 'var(--text)',
            fontWeight: 700,
            fontSize: '1.05rem',
          }}
        >
          <BrandMark size={26} />
          <span>AppSentinel AI</span>
        </Link>

        <nav aria-label="Primary">
          <div className="row">
            <Link href="/pricing" className="btn btn-ghost btn-sm">
              Pricing
            </Link>
            <Link href="/docs" className="btn btn-ghost btn-sm">
              Docs &amp; Security
            </Link>
            <Link href="/admin" className="btn btn-ghost btn-sm">
              Operator Console
            </Link>
            <ThemeToggle />
            <Link href="/login" className="btn btn-sm">
              Sign in
            </Link>
            <Link href="/signup" className="btn btn-primary btn-sm">
              Create Workspace
            </Link>
          </div>
        </nav>
      </div>
    </header>
  );
}
