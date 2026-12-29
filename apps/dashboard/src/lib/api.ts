// Empty default uses same-origin Next.js /v1/* proxy so HttpOnly SameSite=Lax cookies
// work identically on localhost:3000, 127.0.0.1:3000, and iOS Simulator without cross-site cookie drops.
export const API_BASE =
  (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_API_URL) || '';

export interface ApiErrorPayload {
  status: number;
  code?: string;
  dimension?: string;
  message: string;
  recommendedAction?: string;
  issues?: Array<{ path: string; message: string }>;
}

export class ApiClientError extends Error {
  constructor(public readonly payload: ApiErrorPayload) {
    super(payload.message);
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Uint8Array) && !(init.body instanceof Blob) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }

  if (!res.ok) {
    const msg =
      (parsed && typeof parsed === 'object' && (parsed.message || parsed.error)) ||
      (typeof parsed === 'string' && parsed) ||
      `Request failed with HTTP ${res.status}`;
    throw new ApiClientError({
      status: res.status,
      code: parsed?.code,
      dimension: parsed?.dimension,
      message: Array.isArray(msg) ? msg.join('; ') : String(msg),
      recommendedAction: parsed?.recommendedAction,
      issues: parsed?.issues,
    });
  }
  return parsed as T;
}

export function formatMoneyMinor(amountMinor: number, currency: 'INR' | 'USD'): string {
  const major = amountMinor / 100;
  try {
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: major % 1 === 0 ? 0 : 2,
    }).format(major);
  } catch {
    return `${currency} ${major.toFixed(2)}`;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
