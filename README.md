# AppSentinel AI

**Status:** P0-A + P0-B Pilot Engineering Foundation (Sandbox Billing Only — Not Certified or Production-Ready)  
**Working Name:** AppSentinel AI

AppSentinel AI is a multi-tenant developer platform for authorized mobile application release auditing, deterministic quality gates, release comparison, and subscription-gated operational governance.

## What Is Implemented Today (P0-A + P0-B)

### P0-A — Subscription-First Commercial Foundation & Restricted Operator Console
- **Multi-Tenant Identity & RBAC**: Scrypt password hashing, HTTP-only signed/database-backed sessions, TOTP MFA enrollment/verification (required for privileged operator actions), and organization/project role enforcement (`owner`, `billing_admin`, `security_reviewer`, `developer`, `qa_engineer`, `release_manager`, `viewer`) plus separated internal staff roles (`platform_admin`, `billing_ops`, `support_agent`, `infra_ops`, `security_response`, `rule_reviewer`).
- **Provider-Agnostic Subscription & Billing Foundation (Sandbox Only)**:
  - Versioned `plan_catalog`, `plan_versions`, `price_versions` stored in integer minor currency units (INR paise & USD cents).
  - `BillingProviderAdapter` interface with a deterministic `SandboxFakeBillingAdapter` (signed HMAC-SHA256 webhook verification) and stubbed provider contracts ready for official Stripe/Razorpay test credentials.
  - Full subscription lifecycle state machine (`FREE`, `TRIALING`, `CHECKOUT_PENDING`, `ACTIVE`, `PAST_DUE`, `GRACE_RESTRICTED`, `CANCEL_AT_PERIOD_END`, `EXPIRED`, `SUSPENDED`, `CANCELLED`).
  - Verified webhook ingestion (`POST /v1/billing/webhooks/:provider`) with constant-time signature checks, event deduplication, out-of-order timestamp protection, transactional entitlement recalculation, and reconciliation endpoint.
- **Atomic Usage Ledger & Spending Controls**:
  - 5-dimension server-side authorization gate: Identity/Role -> Target Scope -> Subscription Entitlement -> Atomic Quota/Spending Reservation -> Operational Safety.
  - Preflight cost estimates, race-safe idempotent `usage_reservations`, trusted settlement (`usage_events`), unused-reservation release on cancellation/failure, configurable soft/hard spending caps, and 70%/90%/100% threshold alerts.
- **Minimal Restricted Internal Operator Console (`/admin/*`)**:
  - Separate staff authentication + MFA requirement, aggregate KPI overview with metric definitions, sanitized customer metadata (never exposes APK binaries, raw secrets, or source), billing/reconciliation exceptions, usage aggregation, safe idempotent job retry/cancel, signed rule catalog inspection, feature flags (cannot bypass consent/scope/spend caps), sanitized support ticket queue, and immutable append-only audit log.

### P0-B — Authorized Android APK Static Audit Vertical Slice
- **Explicit Expiring Target Scopes**: Package ID binding, verified owner attestation, environment scope (`staging` / `development` / `public_insight`), and strict separation preventing public listing mode from running private scans.
- **Quarantined Upload Pipeline**: Magic-byte validation, file size cap, zip-slip path traversal rejection, symlink rejection, decompression-bomb ratio/size rejection, SHA-256 immutable release digest, and tenant-scoped private storage.
- **Isolated Python Static Worker (`workers/static/`)**:
  - Executed in an isolated subprocess with clean environment (zero DB or payment secrets), CPU/memory/time limits, and rule-bundle SHA-256 verification.
  - Parses real ZIP archives, decodes binary `AndroidManifest.xml` (AXML format), parses `classes*.dex` string tables, inspects `META-INF` signing files and dependency version markers, and separates **observed facts** from **heuristic framework clues**.
  - Runs versioned OWASP MASVS/MASTG rules with server + worker secret masking so raw secret-like strings never persist in DB, logs, UI, or reports.
  - Emits explicit per-rule `coverage_records` (`EXECUTED_PASS`, `EXECUTED_FAIL`, `SKIPPED`, `UNSUPPORTED`, `ERROR`, `NOT_REQUESTED`).
- **Live SSE Progress, Baseline Comparison, Deterministic Release Gate & Reports**:
  - Real-time SSE (`GET /v1/runs/:id/events`) with polling fallback and idempotent cancellation.
  - Matched-scope release comparison (`NEW`, `EXISTING`, `RESOLVED_VERIFIED`, `REOPENED`, `NOT_RETESTED` — missing coverage or changed rule version is never marked resolved).
  - Policy Gate (`BLOCK` / `REVIEW` / `PASS_WITHIN_TESTED_SCOPE` / `INCOMPLETE`) with audited human override.
  - Redacted JSON and printable HTML report exports + scoped CLI (`apps/cli`).

## Planned (Not Yet Implemented)
- P0/P1: Flutter first-party SDK vertical slice & production observability ingestion.
- P1: Android device lab & scripted runtime journeys, API contract runner, Journey Risk Graph, constrained RCA & AI proposals, iOS Mac runner.
- P2/P3: Visual regression & self-healing selectors, full CycloneDX/SPDX SBOM advisory feeds, enterprise SSO/private runners, Application Health Passport signing, BYO AI, project knowledge base, desktop/mobile companions.

## Local Setup

### Prerequisites
- Node.js >= 20 (`npm` workspaces)
- Python 3.10+ (standard library only for the static worker and synthetic APK fixture generator)
- Optional: PostgreSQL 17 (by default local dev and tests use embedded PostgreSQL via `@electric-sql/pglite`, sharing the exact same PostgreSQL `.sql` migrations)

### Quick Start
```bash
cp .env.example .env
npm install
npm run fixtures:generate
npm run build
npm test
```

### Run Locally
```bash
# Terminal 1 — API control plane (http://localhost:4000)
npm run dev:api

# Terminal 2 — Web dashboard (http://localhost:3000)
npm run dev:dashboard
```

### Demo Accounts (Seeded in Local Sandbox Dev Only)
When running locally with `NODE_ENV=development` (or after clicking **Seed Synthetic Pilot Workspace** in the UI), synthetic fixtures are created using non-real credentials and authorized synthetic APKs (`packages/test-fixtures/generated/`). Never use development seed accounts in staging or production.

## Repository Structure
- `apps/api` — NestJS API control plane, PostgreSQL migrations, billing, auth, admin, and scan orchestration
- `apps/dashboard` — Next.js App Router dashboard (customer workspace + restricted internal `/admin` console)
- `apps/cli` — Scoped CLI client for CI release gating
- `workers/static` — Isolated Python Android APK static analyzer + unit/benchmark tests
- `packages/contracts` — Shared Zod schemas and TypeScript contracts
- `packages/rules` — Versioned OWASP MASVS/MASTG static rule catalog, SHA-256 manifest, and masking utilities
- `packages/policy` — Entitlement/quota evaluator, release gate engine, and release diff/fix verification logic
- `packages/reporting` — Canonical redacted JSON and printable HTML report renderer
- `packages/test-fixtures` — Generator for authorized clean, seeded-risk, patched, and malicious-archive synthetic APK fixtures
- `infra/dev` — Local Postgres/Redis compose file and automated backup/restore drill script
- `docs/` — Phased backlog, ADRs, threat model, and operational runbooks

## Known Limitations & Non-Promises
- **Sandbox billing only**: No real payment gateway account is connected; pricing values are unvalidated pilot hypotheses.
- **Static analysis scope**: Android APK manifest/DEX/archive static checks only; does not analyze encrypted/obfuscated native binary logic, iOS FairPlay apps, or runtime business logic.
- **Not production-ready**: Requires independent security review, merchant/legal/tax review, external vault/KMS integration, containerized worker sandboxing (e.g., gVisor/Firecracker), and dedicated object storage before accepting untrusted commercial uploads.
