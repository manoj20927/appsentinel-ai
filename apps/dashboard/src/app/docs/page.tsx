import React from 'react';
import { PublicHeader } from '@/components/PublicHeader';

export default function DocsPage() {
  return (
    <>
      <PublicHeader />
      <main id="main-content" className="public-main stack" tabIndex={-1} style={{ gap: 22 }}>
        <div>
          <h1>Developer Documentation, CLI &amp; Security Boundaries</h1>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            Accurate reference for implemented P0-A and P0-B capabilities.
          </p>
        </div>

        <section className="card stack">
          <h2>1. Scoped CI CLI Integration</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Authenticate via short-lived session/scoped tokens in environment variables only — never pass secrets in CLI
            flags. Exit codes are deterministic for CI release gating: <code className="mono">0</code> ={' '}
            <code className="mono">PASS_WITHIN_TESTED_SCOPE</code>, <code className="mono">2</code> ={' '}
            <code className="mono">BLOCK</code> or <code className="mono">REVIEW</code>, <code className="mono">3</code>{' '}
            = <code className="mono">INCOMPLETE</code> / worker error, <code className="mono">4</code> = auth, scope, or
            quota denial.
          </p>
          <pre className="code-block">{`export APPSENTINEL_API_URL="http://127.0.0.1:4000"
export APPSENTINEL_TOKEN="<scoped-token-from-ci-secret-vault>"

# Upload quarantined APK, execute static rules, evaluate release gate
node apps/cli/dist/index.js scan packages/test-fixtures/generated/fieldwork-v1.1.0-patched.apk \\
  --project <PROJECT_ID> \\
  --scope <AUTHORIZED_SCOPE_ID> \\
  --version 1.1.0 --build 102

# Compare candidate against baseline (verifies matching rule coverage)
node apps/cli/dist/index.js compare --project <PROJECT_ID> --base <BASE_ID> --candidate <CANDIDATE_ID>

# Export redacted HTML or JSON release report
node apps/cli/dist/index.js report <RELEASE_ID> --format html > release-report.html`}</pre>
        </section>

        <section className="card stack">
          <h2>2. Static Ruleset &amp; Honest Coverage Model</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Every static run verifies the SHA-256 canonical digest of <code className="mono">packages/rules/rules.json</code>{' '}
            against <code className="mono">manifest.json</code> before executing. Each rule writes an explicit coverage
            record (<code className="mono">EXECUTED_PASS</code>, <code className="mono">EXECUTED_FAIL</code>,{' '}
            <code className="mono">SKIPPED</code>, <code className="mono">UNSUPPORTED</code>, or{' '}
            <code className="mono">ERROR</code>). Missing or skipped coverage is never reported as a fix or a pass.
          </p>
          <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="docs-rules-cap">
            <table className="data-table stack-mobile">
              <caption id="docs-rules-cap">Implemented Android Static Ruleset v1.0.0</caption>
              <thead>
                <tr>
                  <th scope="col">Rule ID</th>
                  <th scope="col">OWASP Reference</th>
                  <th scope="col">Severity</th>
                  <th scope="col">Required for Gate</th>
                  <th scope="col">Inspection Source</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row" className="mono">AND-CFG-001</th>
                  <td data-label="OWASP" className="mono">MASVS-CODE-2 / MASTG-TEST-0039</td>
                  <td data-label="Severity">High (Confirmed)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">Binary AndroidManifest.xml (AXML)</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-NET-001</th>
                  <td data-label="OWASP" className="mono">MASVS-NETWORK-1 / MASTG-TEST-0024</td>
                  <td data-label="Severity">High (Confirmed)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">Binary AndroidManifest.xml (AXML)</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-STO-001</th>
                  <td data-label="OWASP" className="mono">MASVS-STORAGE-2 / MASTG-TEST-0009</td>
                  <td data-label="Severity">Medium (Confirmed)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">Binary AndroidManifest.xml (AXML)</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-PLT-001</th>
                  <td data-label="OWASP" className="mono">MASVS-PLATFORM-1 / MASTG-TEST-0029</td>
                  <td data-label="Severity">High (Likely)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">Binary AndroidManifest.xml components</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-SEC-001</th>
                  <td data-label="OWASP" className="mono">MASVS-STORAGE-1 / MASTG-TEST-0012</td>
                  <td data-label="Severity">Critical (Likely)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">classes*.dex string pool (always masked)</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-LOG-001</th>
                  <td data-label="OWASP" className="mono">MASVS-STORAGE-2 / MASTG-TEST-0003</td>
                  <td data-label="Severity">Medium (Possible)</td>
                  <td data-label="Required">No</td>
                  <td data-label="Source">classes*.dex string pool</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-CRY-001</th>
                  <td data-label="OWASP" className="mono">MASVS-CRYPTO-1 / MASTG-TEST-0014</td>
                  <td data-label="Severity">High (Likely)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">classes*.dex string pool</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-DEP-001</th>
                  <td data-label="OWASP" className="mono">MASVS-CODE-3 / MASTG-TEST-0041</td>
                  <td data-label="Severity">High (Likely)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">META-INF/*.version descriptors</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-SIG-001</th>
                  <td data-label="OWASP" className="mono">MASVS-CODE-1 / MASTG-TEST-0038</td>
                  <td data-label="Severity">Medium (Confirmed)</td>
                  <td data-label="Required">Yes</td>
                  <td data-label="Source">META-INF signing entries</td>
                </tr>
                <tr>
                  <th scope="row" className="mono">AND-PRV-001</th>
                  <td data-label="OWASP" className="mono">MASVS-PRIVACY-1 / MASTG-TEST-0045</td>
                  <td data-label="Severity">Info (Confirmed)</td>
                  <td data-label="Required">No</td>
                  <td data-label="Source">Declared manifest permissions</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="card stack">
          <h2>3. Security &amp; Privacy Architecture</h2>
          <ul className="small muted" style={{ paddingInlineStart: 18, margin: 0, display: 'grid', gap: 6 }}>
            <li>
              <strong>Authorization before computation:</strong> Every scan verifies Role, Expiring Target Scope, Plan
              Entitlement, Atomic Quota/Spending Cap, and Quarantine Safety.
            </li>
            <li>
              <strong>Quarantined parsing:</strong> Untrusted APK files are never extracted to arbitrary filesystem paths.
              Zip-slip (<code className="mono">..</code>), symlinks, absolute entries, and high-ratio decompression bombs
              are rejected before analysis.
            </li>
            <li>
              <strong>Secret redaction:</strong> Detected secret-like literals are masked inside the isolated worker before
              stdout serialization and re-checked by the API before persistence or report rendering.
            </li>
            <li>
              <strong>No silent billing:</strong> Subscriptions activate strictly via HMAC-SHA256 verified provider webhooks
              with event deduplication and out-of-order timestamp protection.
            </li>
          </ul>
        </section>
      </main>
    </>
  );
}
