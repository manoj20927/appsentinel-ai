# Local Development, Support Diagnostics & Backup/Restore Recovery Runbook

## 1. Local Development
1. Copy `.env.example` to `.env`.
2. Run `npm install && npm run fixtures:generate && npm run build`.
3. Run `npm test` to execute Python worker unit/benchmark tests, policy/rule/reporting unit tests, NestJS API security/billing/scan integration tests, and the recovery drill.
4. Start API (`npm run dev:api`) on `:4000` and Dashboard (`npm run dev:dashboard`) on `:3000`.

## 2. Switching to Native PostgreSQL 17
```bash
createdb appsentinel_dev
DATABASE_URL=postgresql://postgres@127.0.0.1:5432/appsentinel_dev npm run dev:api
```
All migrations in `apps/api/src/db/migrations/` run automatically on startup (or via `npm run migrate --workspace=@appsentinel/api`).

## 3. Backup & Restore Recovery Drill (Section 33.3)
Run the automated synthetic recovery drill:
```bash
npm run test:recovery
```
This script:
1. Initializes a source database and storage directory with two isolated tenants, a verified sandbox subscription, usage reservations/events, an authorized APK release, and audit logs.
2. Captures a consistent snapshot backup (SQL dump + storage manifest + SHA-256 checksums) into an isolated temporary backup directory.
3. Restores into a clean target database and target storage directory without connecting to any external payment or scanning endpoint.
4. Verifies row counts, tenant isolation, billing ledger balance, audit log integrity, and artifact digest matching, measuring elapsed RTO.

## 4. Incident Playbooks (Summary)
- **Lost / timed-out static worker**: Task transitions to `FAILED` (or `CANCELLED`), unused `usage_reservations` release idempotently, coverage records mark unexecuted rules as `ERROR`, and operator may trigger a safe idempotent retry only if scope and quota remain valid.
- **Malicious / malformed upload**: Quarantine validator rejects archive before storage commit, records `REJECTED` state and audit event; artifact never reaches worker.
- **Billing webhook outage**: Verified active subscriptions remain in their documented state; once provider recovers, trigger `POST /v1/admin/billing/reconcile` (MFA-gated `billing_ops` or `platform_admin`) to reconcile idempotently.
- **Secret exposure suspicion**: Revoke affected session/ingest/webhook secrets immediately, verify redaction tests, inspect append-only `audit_events`, and notify affected organization owners.
