'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api';

export default function AppIndexPage() {
  const router = useRouter();
  useEffect(() => {
    apiFetch<{ user: { staffRole: string | null }; memberships: Array<{ organizationId: string }> }>('/v1/auth/me')
      .then((res) => {
        if (res.memberships[0]) {
          router.replace(`/app/${res.memberships[0].organizationId}/projects`);
        } else if (res.user.staffRole) {
          router.replace('/admin');
        } else {
          router.replace('/signup');
        }
      })
      .catch(() => router.replace('/login'));
  }, [router]);

  return (
    <main id="main-content" className="public-main" tabIndex={-1}>
      <p className="muted">Loading your workspace…</p>
    </main>
  );
}
