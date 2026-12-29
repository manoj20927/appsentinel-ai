import type { ReleaseGateEvaluation, ReleaseComparisonResult } from '@appsentinel/policy';
import { redactSensitiveText } from '@appsentinel/rules';

export interface ReleaseReportInput {
  generatedAt: string;
  organizationName: string;
  projectName: string;
  packageIdentifier: string;
  releaseId: string;
  versionName: string;
  buildNumber: string;
  artifactSha256: string;
  environment: string;
  scopeSummary: {
    scopeId: string;
    environment: string;
    ownerAttestation: string;
    expiresAt: string;
  };
  runSummary: {
    runId: string;
    status: string;
    scannerName: string;
    scannerVersion: string;
    rulesetVersion: string;
    rulesetDigestSha256: string;
    startedAt: string;
    completedAt: string | null;
  };
  gate: ReleaseGateEvaluation;
  findings: Array<{
    id: string;
    ruleId: string;
    ruleVersion: string;
    category: string;
    standardControlRefs: string[];
    severity: string;
    confidence: string;
    status: string;
    title: string;
    summary: string;
    affectedComponent: string;
    evidenceRedacted: string;
    remediation: string;
  }>;
  coverage: Array<{
    ruleId: string;
    ruleVersion: string;
    status: string;
    reason: string | null;
  }>;
  limitations: string[];
  comparison?: ReleaseComparisonResult | null;
}

export function buildRedactedJsonReport(input: ReleaseReportInput): Record<string, unknown> {
  return {
    reportSchemaVersion: '1.0.0',
    product: 'AppSentinel AI',
    generatedAt: input.generatedAt,
    notice:
      'Authorized static release assessment report. Contains redacted evidence only. This report is not a security certification or guarantee of complete vulnerability absence.',
    organizationName: input.organizationName,
    project: {
      name: input.projectName,
      packageIdentifier: input.packageIdentifier,
    },
    release: {
      id: input.releaseId,
      versionName: input.versionName,
      buildNumber: input.buildNumber,
      artifactSha256: input.artifactSha256,
      environment: input.environment,
    },
    scope: input.scopeSummary,
    run: input.runSummary,
    gate: input.gate,
    coverage: input.coverage,
    findings: input.findings.map((f) => ({
      ...f,
      summary: redactSensitiveText(f.summary),
      evidenceRedacted: redactSensitiveText(f.evidenceRedacted),
    })),
    comparison: input.comparison ?? null,
    limitations: input.limitations,
  };
}

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildRedactedHtmlReport(input: ReleaseReportInput): string {
  const findingsRows =
    input.findings.length === 0
      ? `<tr><td colspan="6">No findings triggered by executed rules within tested scope.</td></tr>`
      : input.findings
          .map(
            (f) => `<tr>
  <td><strong>${esc(f.severity.toUpperCase())}</strong><br><small>${esc(f.confidence)}</small></td>
  <td><code>${esc(f.ruleId)}</code> <small>v${esc(f.ruleVersion)}</small></td>
  <td><strong>${esc(f.title)}</strong><br><small>${esc(redactSensitiveText(f.summary))}</small></td>
  <td><code>${esc(f.affectedComponent)}</code></td>
  <td><code>${esc(redactSensitiveText(f.evidenceRedacted))}</code></td>
  <td>${esc(f.remediation)}</td>
</tr>`,
          )
          .join('\n');

  const coverageRows = input.coverage
    .map(
      (c) => `<tr>
  <td><code>${esc(c.ruleId)}</code></td>
  <td>v${esc(c.ruleVersion)}</td>
  <td><strong>${esc(c.status)}</strong></td>
  <td>${esc(c.reason ?? '—')}</td>
</tr>`,
    )
    .join('\n');

  const limitationsItems = input.limitations.map((l) => `<li>${esc(l)}</li>`).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>AppSentinel AI Release Report — ${esc(input.projectName)} ${esc(input.versionName)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #142033; background: #ffffff; margin: 2rem auto; max-width: 1024px; line-height: 1.5; }
    header { border-bottom: 2px solid #dde4ec; padding-bottom: 1rem; margin-bottom: 1.5rem; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.75rem; background: #f5f7fa; padding: 1rem; border: 1px solid #dde4ec; border-radius: 8px; }
    .badge { display: inline-block; padding: 0.25rem 0.6rem; border-radius: 6px; font-weight: 700; font-size: 0.875rem; border: 1px solid currentColor; }
    .BLOCK { color: #b42334; background: #fdecee; }
    .REVIEW { color: #8c5a0b; background: #fef7e6; }
    .INCOMPLETE { color: #526277; background: #eef2f6; }
    .PASS_WITHIN_TESTED_SCOPE { color: #0f6d55; background: #e8f7f2; }
    table { width: 100%; border-collapse: collapse; margin: 1rem 0 1.5rem; font-size: 0.9rem; }
    th, td { border: 1px solid #dde4ec; padding: 0.55rem 0.65rem; text-align: left; vertical-align: top; }
    th { background: #f5f7fa; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.84em; word-break: break-word; }
    .disclaimer { border-left: 4px solid #3978bd; background: #f0f6fc; padding: 0.75rem 1rem; margin: 1rem 0; }
  </style>
</head>
<body>
  <header>
    <h1>AppSentinel AI — Authorized Static Release Report</h1>
    <p><strong>${esc(input.organizationName)}</strong> · ${esc(input.projectName)} (<code>${esc(input.packageIdentifier)}</code>) · Release <code>${esc(input.versionName)} (${esc(input.buildNumber)})</code></p>
    <p>Gate Decision: <span class="badge ${esc(input.gate.effectiveDecision)}">${esc(input.gate.effectiveDecision)}</span></p>
  </header>

  <div class="disclaimer">
    <strong>Scope &amp; Integrity Notice:</strong> ${esc(input.gate.disclaimer)}
  </div>

  <section class="meta">
    <div><strong>Artifact SHA-256</strong><br><code>${esc(input.artifactSha256)}</code></div>
    <div><strong>Authorized Environment</strong><br>${esc(input.scopeSummary.environment)} (expires ${esc(input.scopeSummary.expiresAt)})</div>
    <div><strong>Scanner &amp; Ruleset</strong><br>${esc(input.runSummary.scannerName)} v${esc(input.runSummary.scannerVersion)} / Rules v${esc(input.runSummary.rulesetVersion)}</div>
    <div><strong>Generated</strong><br>${esc(input.generatedAt)}</div>
  </section>

  <h2>Findings (${input.findings.length})</h2>
  <table>
    <thead>
      <tr>
        <th scope="col">Severity / Confidence</th>
        <th scope="col">Rule</th>
        <th scope="col">Finding</th>
        <th scope="col">Component</th>
        <th scope="col">Redacted Evidence</th>
        <th scope="col">Remediation</th>
      </tr>
    </thead>
    <tbody>
      ${findingsRows}
    </tbody>
  </table>

  <h2>Rule Coverage (${input.coverage.length})</h2>
  <table>
    <thead>
      <tr>
        <th scope="col">Rule ID</th>
        <th scope="col">Version</th>
        <th scope="col">Coverage Status</th>
        <th scope="col">Detail</th>
      </tr>
    </thead>
    <tbody>
      ${coverageRows}
    </tbody>
  </table>

  <h2>Scope Limitations</h2>
  <ul>
    ${limitationsItems}
  </ul>
</body>
</html>`;
}
