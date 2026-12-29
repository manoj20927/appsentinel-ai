import React from 'react';

export function BrandMark({
  size = 24,
  decorative = true,
}: {
  size?: number;
  decorative?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden={decorative ? 'true' : undefined}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : 'AppSentinel AI emblem'}
    >
      <path
        d="M14 2.5L23.5 6.4V13.8C23.5 19.6 19.4 24.1 14 25.8C8.6 24.1 4.5 19.6 4.5 13.8V6.4L14 2.5Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="14" cy="13.8" r="5.3" stroke="var(--primary)" strokeWidth="1.8" strokeDasharray="24 6" />
      <path
        d="M11.6 13.8L13.3 15.5L16.8 11.9"
        stroke="var(--success)"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
