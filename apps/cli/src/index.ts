#!/usr/bin/env node
/**
 * AppSentinel AI Scoped CLI (P0-B CI Gate Client).
 * Reads credentials strictly from environment variables (APPSENTINEL_TOKEN, APPSENTINEL_API_URL)
 * and never logs tokens.
 *
 * Exit codes:
 *   0 = PASS_WITHIN_TESTED_SCOPE / command succeeded
 *   2 = Gate BLOCK or REVIEW (policy action required)
 *   3 = Gate INCOMPLETE / run FAILED or REJECTED
 *   4 = Auth, scope, quota, or CLI argument error
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const API_URL = (process.env.APPSENTINEL_API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');
const TOKEN = process.env.APPSENTINEL_TOKEN ?? '';

function fail(code: number, msg: string): never {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(code);
}

async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    fail(4, `HTTP ${res.status} on ${path}: ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`);
  }
  return parsed as T;
}

async function cmdProjects(orgId: string, jsonOut: boolean): Promise<void> {
  const projects = await apiJson<Array<Record<string, unknown>>>(`/v1/organizations/${orgId}/projects`);
  if (jsonOut) {
    process.stdout.write(JSON.stringify(projects, null, 2) + '\n');
    return;
  }
  for (const p of projects) {
    process.stdout.write(`${p.id}  ${p.name}  (${p.packageIdentifier})  env=${p.defaultEnvironment}\n`);
  }
}

async function cmdScan(opts: {
  projectId: string;
  scopeId: string;
  apkPath: string;
  versionName?: string;
  buildNumber?: string;
  jsonOut: boolean;
}): Promise<void> {
  const bytes = readFileSync(opts.apkPath);
  const fileName = basename(opts.apkPath);

  const sess = await apiJson<{ artifactId: string }>(`/v1/projects/${opts.projectId}/artifacts/upload-session`, {
    method: 'POST',
    body: JSON.stringify({
      fileName,
      contentType: 'application/vnd.android.package-archive',
      expectedSizeBytes: bytes.length,
    }),
  });

  const upRes = await fetch(`${API_URL}/v1/artifacts/${sess.artifactId}/upload`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/octet-stream',
    },
    body: bytes,
  });
  if (!upRes.ok) {
    fail(4, `Artifact upload failed (${upRes.status}): ${await upRes.text()}`);
  }

  await apiJson(`/v1/artifacts/${sess.artifactId}/complete`, { method: 'POST' });

  const release = await apiJson<{ id: string; versionName: string; artifactSha256: string }>(
    `/v1/projects/${opts.projectId}/releases`,
    {
      method: 'POST',
      body: JSON.stringify({
        artifactId: sess.artifactId,
        versionName: opts.versionName,
        buildNumber: opts.buildNumber,
        environment: 'staging',
      }),
    },
  );

  const run = await apiJson<{ id: string; status: string }>(`/v1/releases/${release.id}/runs`, {
    method: 'POST',
    body: JSON.stringify({
      scopeId: opts.scopeId,
      modules: ['android_static_audit'],
    }),
  });

  let current = run;
  const terminal = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'REJECTED', 'CANCELLED']);
  for (let i = 0; i < 60 && !terminal.has(current.status); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    current = await apiJson<{ id: string; status: string }>(`/v1/runs/${run.id}`);
  }

  const gate = await apiJson<{
    effectiveDecision: string;
    computedDecision: string;
    reasons: string[];
    disclaimer: string;
  }>(`/v1/releases/${release.id}/gate`);

  const summary = {
    releaseId: release.id,
    artifactSha256: release.artifactSha256,
    runId: current.id,
    runStatus: current.status,
    gate,
  };

  if (opts.jsonOut) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } else {
    process.stdout.write(`Release: ${release.id} (SHA-256: ${release.artifactSha256})\n`);
    process.stdout.write(`Run:     ${current.id} (${current.status})\n`);
    process.stdout.write(`Gate:    ${gate.effectiveDecision}\n`);
    for (const r of gate.reasons) process.stdout.write(`  - ${r}\n`);
    process.stdout.write(`Note:    ${gate.disclaimer}\n`);
  }

  if (gate.effectiveDecision === 'PASS_WITHIN_TESTED_SCOPE') process.exit(0);
  if (gate.effectiveDecision === 'BLOCK' || gate.effectiveDecision === 'REVIEW') process.exit(2);
  process.exit(3);
}

async function cmdCompare(projectId: string, baseId: string, candidateId: string, jsonOut: boolean): Promise<void> {
  const diff = await apiJson<Record<string, unknown>>(
    `/v1/projects/${projectId}/compare?base=${encodeURIComponent(baseId)}&candidate=${encodeURIComponent(candidateId)}`,
  );
  if (jsonOut) {
    process.stdout.write(JSON.stringify(diff, null, 2) + '\n');
    return;
  }
  const counts = diff.counts as Record<string, number>;
  process.stdout.write(
    `Comparison (comparable=${String(diff.comparableScope)}): resolved_verified=${counts.resolvedVerified}, existing=${counts.existing}, new=${counts.new}, not_retested=${counts.notRetested}\n`,
  );
}

async function cmdReport(releaseId: string, format: 'json' | 'html'): Promise<void> {
  const res = await fetch(`${API_URL}/v1/releases/${releaseId}/report?format=${format}`, {
    headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {},
  });
  if (!res.ok) fail(4, `Report export failed (${res.status}): ${await res.text()}`);
  process.stdout.write(await res.text() + '\n');
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const jsonOut = args.includes('--json');

  if (!cmd || cmd === '--help' || cmd === '-h') {
    process.stdout.write(
      [
        'AppSentinel AI CLI (CI Release Gate Client)',
        'Environment: APPSENTINEL_API_URL, APPSENTINEL_TOKEN',
        '',
        'Commands:',
        '  projects --org <orgId> [--json]',
        '  scan <apkPath> --project <projectId> --scope <scopeId> [--version <v>] [--build <b>] [--json]',
        '  status <runId> [--json]',
        '  compare --project <projectId> --base <releaseId> --candidate <releaseId> [--json]',
        '  report <releaseId> [--format json|html]',
      ].join('\n') + '\n',
    );
    return;
  }

  if (!TOKEN) {
    fail(4, 'Set APPSENTINEL_TOKEN via environment variable (never pass secrets as CLI flags).');
  }

  if (cmd === 'projects') {
    const orgId = getFlag(args, '--org');
    if (!orgId) fail(4, 'Missing --org <orgId>');
    await cmdProjects(orgId, jsonOut);
  } else if (cmd === 'scan') {
    const apkPath = args[1];
    const projectId = getFlag(args, '--project');
    const scopeId = getFlag(args, '--scope');
    if (!apkPath || !projectId || !scopeId) fail(4, 'Usage: scan <apkPath> --project <id> --scope <id>');
    await cmdScan({
      apkPath,
      projectId,
      scopeId,
      versionName: getFlag(args, '--version'),
      buildNumber: getFlag(args, '--build'),
      jsonOut,
    });
  } else if (cmd === 'status') {
    const runId = args[1];
    if (!runId) fail(4, 'Missing <runId>');
    const run = await apiJson<Record<string, unknown>>(`/v1/runs/${runId}`);
    process.stdout.write(JSON.stringify(run, null, 2) + '\n');
  } else if (cmd === 'compare') {
    const projectId = getFlag(args, '--project');
    const baseId = getFlag(args, '--base');
    const candId = getFlag(args, '--candidate');
    if (!projectId || !baseId || !candId) fail(4, 'Usage: compare --project <id> --base <id> --candidate <id>');
    await cmdCompare(projectId, baseId, candId, jsonOut);
  } else if (cmd === 'report') {
    const releaseId = args[1];
    const fmt = getFlag(args, '--format') === 'html' ? 'html' : 'json';
    if (!releaseId) fail(4, 'Missing <releaseId>');
    await cmdReport(releaseId, fmt);
  } else {
    fail(4, `Unknown command '${cmd}'. Run with --help.`);
  }
}

main().catch((err) => fail(4, err instanceof Error ? err.message : String(err)));
