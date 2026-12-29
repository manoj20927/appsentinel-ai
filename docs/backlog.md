# AppSentinel AI — Phased Engineering Backlog

Mapped from Blueprint v1.4 (Sections 23, 25, 26, 29, 30, 34).

## Phase P0-A: Subscription-First Commercial Foundation & Minimal Operator Console (Implemented in v0.1)
1. **Identity, Multi-Tenancy & RBAC**
   - Email/password signup & login with scrypt hashing, HTTP-only signed/DB sessions, TOTP MFA for admins/operators.
   - Organization & project scoping; every tenant table carries `organization_id` and is filtered server-side.
   - Distinct customer roles vs internal staff operator roles.
2. **Versioned Plan Catalog & Test-Mode Billing**
   - Immutable `plan_catalog`, `plan_versions`, `price_versions` (minor integer currency units).
   - `BillingProviderAdapter` with deterministic `SandboxFakeBillingAdapter` (HMAC-SHA256 signed webhooks) and adapter interfaces for Stripe/Razorpay test mode.
   - Explicit subscription state machine, deduplicated webhook processor, out-of-order protection, and reconciliation service.
3. **Entitlements, Usage Ledger & Spending Policy**
   - 5-dimension server-side authorization gate.
   - Preflight estimate, atomic `usage_reservations`, trusted `usage_events` settlement, idempotent release on cancel/failure, soft/hard caps, and threshold alerts (70%/90%/100%).
4. **Minimal Restricted Internal Operator Console (`/admin/*`)**
   - Separate MFA-gated operator workspace: aggregate KPIs, sanitized customer lookup, billing reconciliation, usage aggregation, safe idempotent job retry/cancel, rule catalog, feature flags, sanitized support tickets, immutable audit log.
5. **Backup & Restore Baseline**
   - Automated recovery drill (`infra/dev/recovery-drill.mjs`) validating tenancy, billing ledger integrity, and artifact metadata restoration on synthetic data.

## Phase P0-B: Authorized Android APK Static Audit Vertical Slice (Implemented in v0.1)
1. **Target Scope Authorization**
   - Expiring package-ID scopes with owner verification and strict public-insight vs private-audit separation.
2. **Quarantined Upload & Release Digest**
   - Upload session -> byte upload -> archive validation (size, magic, zip-slip, symlink, decompression bomb) -> immutable SHA-256 release.
3. **Isolated Static Worker (`workers/static/`)**
   - Real binary `AndroidManifest.xml` (AXML) and `classes*.dex` parsing, signature/dependency inventory, versioned MASVS/MASTG rules, SHA-256 rule manifest verification, worker + server secret masking, explicit per-rule coverage records.
4. **Findings, Live SSE Progress, Release Compare, Gate & Export**
   - Real-time SSE progress + cancellation, matched-scope baseline diff distinguishing `RESOLVED_VERIFIED` vs `NOT_RETESTED`, configurable deterministic policy gate (`BLOCK` / `REVIEW` / `PASS_WITHIN_TESTED_SCOPE` / `INCOMPLETE`) with audited override, redacted JSON/HTML reports, and CI CLI.

## Phase P0/P1 (Next — Blocked Until P0-A/P0-B Security Review)
- Flutter first-party SDK (`appsentinel_flutter`) with consent, local redaction, bounded offline queue, fail-open ingestion, and release health dashboard.
- Pilot-requested crash connector (read-only OAuth/scoped token).

## Phase P1 (Following Pilot Demand)
- Android emulator/dedicated device lab with exclusive leases, cleanup verification, scripted journeys, failure simulations, and API contract tests.
- Versioned Journey Risk Graph, constrained RCA hypotheses, user-approved AI test proposals, and iOS dedicated Mac runner private beta.

## Phase P2/P3 (Long-Term Roadmap)
- Visual baseline diffs & policy-bounded selector repair.
- CycloneDX/SPDX SBOM + continuous advisory re-evaluation.
- Signed Application Health Passport, custom policy-as-code, IDE extension, App Intelligence Copilot, BYO AI, project knowledge base, private enterprise runners.
