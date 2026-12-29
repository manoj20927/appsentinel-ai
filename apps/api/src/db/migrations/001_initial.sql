-- AppSentinel AI — Initial PostgreSQL Schema (P0-A + P0-B + Minimal Section 30 Operator Console)
-- Compatible with PostgreSQL 17 and embedded PGlite.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Identity & Multi-Tenant Organizations
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  staff_role TEXT NULL,
  mfa_secret TEXT NULL,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  mfa_verified BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(organization_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);

-- 2. Subscription Catalog, Billing, Entitlements, Usage & Spending (Section 26)
CREATE TABLE IF NOT EXISTS plan_catalog (
  id TEXT PRIMARY KEY,
  tier TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  summary TEXT NOT NULL,
  is_pilot_hypothesis BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS plan_versions (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plan_catalog(id) ON DELETE CASCADE,
  version_number INT NOT NULL,
  features_json JSONB NOT NULL,
  planned_features_json JSONB NOT NULL,
  quotas_json JSONB NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(plan_id, version_number)
);

CREATE TABLE IF NOT EXISTS price_versions (
  id TEXT PRIMARY KEY,
  plan_version_id TEXT NOT NULL REFERENCES plan_versions(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_price_ref TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  billing_interval TEXT NOT NULL,
  tax_note TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS billing_accounts (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_customer_ref TEXT NOT NULL UNIQUE,
  billing_email TEXT NOT NULL,
  billing_status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_version_id TEXT NOT NULL REFERENCES plan_versions(id),
  price_version_id TEXT NULL REFERENCES price_versions(id),
  provider TEXT NOT NULL,
  provider_subscription_ref TEXT NULL UNIQUE,
  state TEXT NOT NULL,
  current_period_start TIMESTAMPTZ NOT NULL,
  current_period_end TIMESTAMPTZ NOT NULL,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  grace_ends_at TIMESTAMPTZ NULL,
  last_provider_event_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_org ON subscriptions(organization_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS billing_checkout_sessions (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  price_version_id TEXT NOT NULL REFERENCES price_versions(id),
  provider TEXT NOT NULL,
  provider_session_ref TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subscription_events (
  id UUID PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_event_ref TEXT NOT NULL UNIQUE,
  organization_id UUID NULL REFERENCES organizations(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  event_occurred_at TIMESTAMPTZ NOT NULL,
  normalized_outcome TEXT NOT NULL,
  payload_redacted_json JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS entitlement_snapshots (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  plan_version_id TEXT NOT NULL REFERENCES plan_versions(id),
  state TEXT NOT NULL,
  features_json JSONB NOT NULL,
  quotas_json JSONB NOT NULL,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  effective_until TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_entitlements_org ON entitlement_snapshots(organization_id, effective_from DESC);

CREATE TABLE IF NOT EXISTS spending_policies (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  hard_cap_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  allow_paid_overage BOOLEAN NOT NULL DEFAULT FALSE,
  overage_cap_minor BIGINT NOT NULL DEFAULT 0 CHECK (overage_cap_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  soft_alert_thresholds_json JSONB NOT NULL DEFAULT '[70,90,100]'::jsonb,
  max_static_scans_per_month INT NULL,
  max_artifact_bytes_per_scan BIGINT NULL,
  updated_by_user_id UUID NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS usage_reservations (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  meter TEXT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  reserved_units BIGINT NOT NULL CHECK (reserved_units >= 0),
  settled_units BIGINT NOT NULL DEFAULT 0 CHECK (settled_units >= 0),
  status TEXT NOT NULL, -- RESERVED | SETTLED | RELEASED
  idempotency_key TEXT NOT NULL UNIQUE,
  resource_ref TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_usage_res_org_meter ON usage_reservations(organization_id, meter, period_start);

CREATE TABLE IF NOT EXISTS usage_events (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  reservation_id UUID NULL REFERENCES usage_reservations(id) ON DELETE SET NULL,
  meter TEXT NOT NULL,
  units BIGINT NOT NULL CHECK (units >= 0),
  unit_cost_estimate_minor BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_estimate_minor >= 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  source_service TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_usage_events_org ON usage_events(organization_id, meter, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_alerts (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  meter TEXT NOT NULL,
  threshold_pct INT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(organization_id, meter, threshold_pct, period_start)
);

CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id UUID NULL REFERENCES subscriptions(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  provider_invoice_ref TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  receipt_url_redacted TEXT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_invoices_org ON invoices(organization_id, issued_at DESC);

CREATE TABLE IF NOT EXISTS reconciliation_jobs (
  id UUID PRIMARY KEY,
  triggered_by_user_id UUID NULL REFERENCES users(id),
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  checked_count INT NOT NULL DEFAULT 0,
  discrepancy_count INT NOT NULL DEFAULT 0,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS billing_audit_events (
  id UUID PRIMARY KEY,
  organization_id UUID NULL REFERENCES organizations(id) ON DELETE SET NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Projects, Scopes, Quarantined Artifacts, Releases, Runs, Findings, Coverage & Gates (P0-B)
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  framework TEXT NOT NULL,
  package_identifier TEXT NOT NULL,
  default_environment TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(organization_id);

CREATE TABLE IF NOT EXISTS scopes (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  package_identifier TEXT NOT NULL,
  allowed_domains_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  allow_private_static_audit BOOLEAN NOT NULL DEFAULT TRUE,
  owner_attestation TEXT NOT NULL,
  verified_by_user_id UUID NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scopes_project ON scopes(organization_id, project_id);

CREATE TABLE IF NOT EXISTS artifacts (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  expected_size_bytes BIGINT NOT NULL,
  actual_size_bytes BIGINT NULL,
  sha256 TEXT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  quarantine_status TEXT NOT NULL, -- UPLOAD_PENDING | VALIDATING | QUARANTINED_OK | REJECTED | DELETED
  rejection_reason TEXT NULL,
  retention_expires_at TIMESTAMPTZ NOT NULL,
  uploaded_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(organization_id, project_id);

CREATE TABLE IF NOT EXISTS releases (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  artifact_id UUID NOT NULL REFERENCES artifacts(id) ON DELETE RESTRICT,
  version_name TEXT NOT NULL,
  build_number TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL,
  environment TEXT NOT NULL,
  git_commit_sha TEXT NULL,
  notes TEXT NULL,
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_releases_project ON releases(organization_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS runs (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  release_id UUID NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  scope_id UUID NOT NULL REFERENCES scopes(id) ON DELETE RESTRICT,
  status TEXT NOT NULL,
  modules_json JSONB NOT NULL,
  disabled_rules_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  scanner_name TEXT NULL,
  scanner_version TEXT NULL,
  ruleset_version TEXT NULL,
  ruleset_digest_sha256 TEXT NULL,
  metadata_json JSONB NULL,
  limitations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  rejection_reason TEXT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  reservation_id UUID NULL REFERENCES usage_reservations(id) ON DELETE SET NULL,
  triggered_by_user_id UUID NOT NULL REFERENCES users(id),
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_runs_release ON runs(organization_id, release_id, created_at DESC);

CREATE TABLE IF NOT EXISTS run_events (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq BIGSERIAL NOT NULL,
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id, seq ASC);

CREATE TABLE IF NOT EXISTS coverage_records (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_coverage_run ON coverage_records(organization_id, run_id);

CREATE TABLE IF NOT EXISTS findings (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  release_id UUID NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  category TEXT NOT NULL,
  standard_control_refs_json JSONB NOT NULL,
  severity TEXT NOT NULL,
  confidence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  affected_component TEXT NOT NULL,
  source_location TEXT NULL,
  expected_behavior TEXT NOT NULL,
  observed_behavior TEXT NOT NULL,
  evidence_redacted TEXT NOT NULL,
  remediation TEXT NOT NULL,
  impact_rationale TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status_reason TEXT NULL,
  status_expires_at TIMESTAMPTZ NULL,
  updated_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_findings_release ON findings(organization_id, release_id);
CREATE INDEX IF NOT EXISTS idx_findings_run ON findings(organization_id, run_id);

CREATE TABLE IF NOT EXISTS gate_overrides (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  release_id UUID NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  decision TEXT NOT NULL,
  reason TEXT NOT NULL,
  approved_by_user_id UUID NOT NULL REFERENCES users(id),
  approved_by_email TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gate_overrides_release ON gate_overrides(organization_id, release_id, created_at DESC);

-- 4. Restricted Operator Console, Support & Append-Only Audit Trail (Section 30)
CREATE TABLE IF NOT EXISTS feature_flags (
  key TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  rollout_scope TEXT NOT NULL DEFAULT 'global', -- global | allowlist | disabled
  allowed_org_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  cannot_bypass_safety BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_user_id UUID NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  description_redacted TEXT NOT NULL,
  project_id UUID NULL REFERENCES projects(id) ON DELETE SET NULL,
  run_id UUID NULL REFERENCES runs(id) ON DELETE SET NULL,
  diagnostics_bundle_json JSONB NULL,
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'normal',
  assigned_staff_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  correlation_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_support_org ON support_tickets(organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY,
  organization_id UUID NULL REFERENCES organizations(id) ON DELETE SET NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NULL,
  correlation_id TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_org_time ON audit_events(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_events(created_at DESC);
