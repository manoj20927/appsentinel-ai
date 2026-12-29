import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Confidence, Severity } from '@appsentinel/contracts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = join(__dirname, '..');

export interface RuleDefinition {
  ruleId: string;
  ruleVersion: string;
  category: string;
  title: string;
  standardControlRefs: string[];
  severity: Severity;
  confidence: Confidence;
  requiredForReleaseGate: boolean;
  description: string;
  remediation: string;
}

export interface RulesetDocument {
  rulesetVersion: string;
  platform: string;
  standardReference: string;
  rules: RuleDefinition[];
  vulnerableDependencyAdvisories: Array<{
    packageName: string;
    affectedVersions: string[];
    fixedVersion: string;
    advisoryRef: string;
    summary: string;
  }>;
}

export interface RulesetManifest {
  rulesetVersion: string;
  algorithm: 'sha256';
  canonicalDigestSha256: string;
  ruleCount: number;
  generatedAt: string;
}

export function getRulesetPaths(): { rulesPath: string; manifestPath: string } {
  return {
    rulesPath: join(PACKAGE_ROOT, 'rules.json'),
    manifestPath: join(PACKAGE_ROOT, 'manifest.json'),
  };
}

export function loadVerifiedRuleset(): { ruleset: RulesetDocument; manifest: RulesetManifest } {
  const { rulesPath, manifestPath } = getRulesetPaths();
  const ruleset = JSON.parse(readFileSync(rulesPath, 'utf8')) as RulesetDocument;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RulesetManifest;
  const computed = createHash('sha256').update(JSON.stringify(ruleset), 'utf8').digest('hex');

  if (computed !== manifest.canonicalDigestSha256) {
    throw new Error(
      `Ruleset integrity check failed: expected ${manifest.canonicalDigestSha256}, got ${computed}`,
    );
  }
  return { ruleset, manifest };
}

/**
 * Masks any secret-like string so raw values never persist in DB, UI, logs, or reports.
 */
export function maskSecretValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 8) {
    return '***REDACTED***';
  }
  return `${trimmed.slice(0, 4)}***REDACTED***${trimmed.slice(-4)}`;
}

const SENSITIVE_PATTERNS: RegExp[] = [
  /SYNTH_TEST_KEY_[A-Za-z0-9_-]{8,}/g,
  /\b(?:sk_live|sk_test|rk_live|rk_test|whsec|rzp_live|rzp_test)_[A-Za-z0-9]{8,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z\-_]{35}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*\b/gi,
  /(password|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?([^\s"',;]{6,})["']?/gi,
];

export function redactSensitiveText(input: string): string {
  let out = input;
  for (const pattern of SENSITIVE_PATTERNS) {
    out = out.replace(pattern, (match, keyName?: string, secretVal?: string) => {
      if (keyName && secretVal) {
        return `${keyName}=${maskSecretValue(secretVal)}`;
      }
      if (/^Bearer\s+/i.test(match)) {
        return 'Bearer ***REDACTED***';
      }
      return maskSecretValue(match);
    });
  }
  return out;
}
