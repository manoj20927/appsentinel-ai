# ADR-0001: Modular Monolith, PostgreSQL Dual-Driver, and Shared Contracts

- **Status:** Accepted (P0-A / P0-B)
- **Date:** 2026-12-29

## Context
AppSentinel AI requires strict tenant isolation, transactional billing/usage reservations, deterministic static scanning, and an accessible developer dashboard without premature distributed microservice sprawl.

## Decision
1. **Modular Monolith Control Plane (`apps/api`, NestJS + TypeScript)**: Single deployable API organized into domain modules (`auth`, `organizations`, `billing`, `usage`, `projects`, `scopes`, `artifacts`, `scans`, `comparisons`, `gates`, `support`, `admin`, `audit`).
2. **PostgreSQL SQL Schema with Dual Runtime Driver**:
   - All schema migrations (`apps/api/src/db/migrations/001_initial.sql`) are standard PostgreSQL DDL.
   - When `DATABASE_URL=postgresql://...` is configured, the API connects via `pg.Pool`.
   - When `DATABASE_URL=pglite://...` (or `:memory:` in tests), the API executes the exact same SQL queries and transactions on embedded PostgreSQL (`@electric-sql/pglite`), giving zero-friction reproducible local dev and fast isolated integration tests without mocking SQL.
3. **Shared Workspace Packages (`packages/*`)**:
   - `@appsentinel/contracts`: Zod runtime validators and shared DTO types.
   - `@appsentinel/rules`: Versioned OWASP MASVS/MASTG rules + SHA-256 integrity manifest + redaction helpers.
   - `@appsentinel/policy`: Pure deterministic entitlement/budget and release-gate/comparison evaluators.
   - `@appsentinel/reporting`: Deterministic redacted JSON and HTML report builder.
4. **Original Next.js Dashboard (`apps/dashboard`)**: App Router UI built with semantic HTML, CSS `light-dark()` tokens, native `<dialog>`, container-query responsive tables, and zero third-party UI template duplication.

## Consequences
- Fast iteration and strict end-to-end type safety across API, CLI, policy engine, and UI.
- Queue execution starts with a durable PostgreSQL-backed task runner + isolated worker adapter, ready to attach Redis/BullMQ workers for horizontal scaling in P1 without rewriting domain logic.
