'use client';

import React, { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';

type StoredScheme = 'light' | 'dark' | null;

function readStored(): StoredScheme {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem('color-scheme');
    return val === 'light' || val === 'dark' ? val : null;
  } catch {
    return null;
  }
}

function getSystemScheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyMeta(stored: StoredScheme): void {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute('content', stored ?? 'light dark');
  }
}

/**
 * Two-state header toggle following Modern Web Guidance:
 * toggles between rendered opposite (stored literally) and system default (removes stored value).
 */
export function ThemeToggle() {
  const [stored, setStored] = useState<StoredScheme>(null);
  const [system, setSystem] = useState<'light' | 'dark'>('dark');

  useEffect(() => {
    setStored(readStored());
    setSystem(getSystemScheme());
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onMq = () => setSystem(mq.matches ? 'dark' : 'light');
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        const next = readStored();
        setStored(next);
        applyMeta(next);
      }
    };
    mq.addEventListener('change', onMq);
    window.addEventListener('storage', onStorage);
    return () => {
      mq.removeEventListener('change', onMq);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const rendered = stored ?? system;

  function handleToggle() {
    const target: 'light' | 'dark' = rendered === 'dark' ? 'light' : 'dark';
    const nextStored: StoredScheme = target === system ? null : target;
    try {
      if (nextStored === null) window.localStorage.removeItem('color-scheme');
      else window.localStorage.setItem('color-scheme', nextStored);
    } catch {
      // Apply in-page even if storage is blocked
    }
    setStored(nextStored);
    applyMeta(nextStored);
  }

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={handleToggle}
      aria-label={rendered === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      title={rendered === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      {rendered === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
      <span className="xs">{rendered === 'dark' ? 'Light' : 'Dark'}</span>
    </button>
  );
}

/**
 * Three-state theme control for Settings surfaces ("System", "Light", "Dark").
 */
export function ThemeSettingsControl() {
  const [stored, setStored] = useState<StoredScheme>(null);
  const [system, setSystem] = useState<'light' | 'dark'>('dark');

  useEffect(() => {
    setStored(readStored());
    setSystem(getSystemScheme());
  }, []);

  function selectScheme(next: StoredScheme) {
    try {
      if (next === null) window.localStorage.removeItem('color-scheme');
      else window.localStorage.setItem('color-scheme', next);
    } catch {
      // ignore
    }
    setStored(next);
    applyMeta(next);
  }

  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ fontWeight: 600, marginBlockEnd: 8 }}>Color scheme preference</legend>
      <div className="row">
        <button
          type="button"
          className={`btn btn-sm ${stored === null ? 'btn-primary' : ''}`}
          aria-pressed={stored === null}
          onClick={() => selectScheme(null)}
        >
          <Monitor size={15} aria-hidden="true" />
          System (Currently {system})
        </button>
        <button
          type="button"
          className={`btn btn-sm ${stored === 'light' ? 'btn-primary' : ''}`}
          aria-pressed={stored === 'light'}
          onClick={() => selectScheme('light')}
        >
          <Sun size={15} aria-hidden="true" />
          Light
        </button>
        <button
          type="button"
          className={`btn btn-sm ${stored === 'dark' ? 'btn-primary' : ''}`}
          aria-pressed={stored === 'dark'}
          onClick={() => selectScheme('dark')}
        >
          <Moon size={15} aria-hidden="true" />
          Dark
        </button>
      </div>
    </fieldset>
  );
}
