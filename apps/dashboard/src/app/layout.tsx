import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AppSentinel AI — Authorized Mobile Release Auditing & Quality Gates',
  description:
    'Multi-tenant mobile release security auditing, deterministic coverage reporting, release comparisons, and subscription-gated governance.',
};

const FOUC_THEME_SCRIPT = `
try {
  var saved = localStorage.getItem('color-scheme');
  var meta = document.querySelector('meta[name="color-scheme"]');
  if (meta && (saved === 'light' || saved === 'dark')) {
    meta.setAttribute('content', saved);
  }
} catch (_) {}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: FOUC_THEME_SCRIPT }} />
      </head>
      <body>
        <a href="#main-content" className="skip-link visually-hidden">
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
