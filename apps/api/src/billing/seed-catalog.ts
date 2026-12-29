import type { PlanQuotas, PlanFeatures } from '@appsentinel/contracts';
import type { DatabaseService } from '../db/database.service.js';

export interface SeedPlanSpec {
  id: string;
  tier: 'free' | 'developer' | 'team' | 'enterprise';
  name: string;
  summary: string;
  planVersionId: string;
  versionNumber: number;
  features: PlanFeatures;
  plannedFeatures: string[];
  quotas: PlanQuotas;
  prices: Array<{
    id: string;
    provider: string;
    providerPriceRef: string;
    currency: 'INR' | 'USD';
    amountMinor: number;
    interval: 'month' | 'year';
    taxNote: string;
  }>;
}

export const INITIAL_PLANS: SeedPlanSpec[] = [
  {
    id: 'plan_free',
    tier: 'free',
    name: 'Free Evaluation',
    summary: 'Authorized static Android APK evaluation with strict monthly caps. No payment details required.',
    planVersionId: 'pv_free_v1',
    versionNumber: 1,
    features: {
      androidStaticAudit: true,
      releaseComparison: true,
      ciGate: false,
      reportExportHtml: true,
      reportExportJson: true,
      runtimeDeviceLab: false,
      flutterSdkIngest: false,
      privateRunner: false,
    },
    plannedFeatures: ['Flutter SDK production ingest (P0/P1 roadmap)'],
    quotas: {
      static_scans: 2,
      artifact_bytes: 50 * 1024 * 1024, // 50 MB / month
      device_minutes: 0,
      ai_inference_units: 0,
      telemetry_events: 0,
      storage_byte_days: 500 * 1024 * 1024,
      max_projects: 1,
      max_seats: 2,
      max_artifact_upload_bytes: 25 * 1024 * 1024,
      retention_days: 14,
    },
    prices: [
      {
        id: 'price_free_inr_mo_v1',
        provider: 'sandbox_fake',
        providerPriceRef: 'sandbox_free_inr_mo',
        currency: 'INR',
        amountMinor: 0,
        interval: 'month',
        taxNote: 'No charge. Evaluation quota only.',
      },
    ],
  },
  {
    id: 'plan_developer',
    tier: 'developer',
    name: 'Developer',
    summary: 'Repeatable Android release audits, matched-scope release comparisons, and CI policy gates for solo devs & small teams.',
    planVersionId: 'pv_developer_v1',
    versionNumber: 1,
    features: {
      androidStaticAudit: true,
      releaseComparison: true,
      ciGate: true,
      reportExportHtml: true,
      reportExportJson: true,
      runtimeDeviceLab: false,
      flutterSdkIngest: false,
      privateRunner: false,
    },
    plannedFeatures: [
      'Flutter SDK observability slice (planned)',
      'Scripted Android runtime journeys (P1 planned)',
    ],
    quotas: {
      static_scans: 30,
      artifact_bytes: 1500 * 1024 * 1024, // 1.5 GB / month
      device_minutes: 0,
      ai_inference_units: 0,
      telemetry_events: 0,
      storage_byte_days: 10_000 * 1024 * 1024,
      max_projects: 5,
      max_seats: 5,
      max_artifact_upload_bytes: 50 * 1024 * 1024,
      retention_days: 90,
    },
    prices: [
      {
        id: 'price_dev_inr_mo_v1',
        provider: 'sandbox_fake',
        providerPriceRef: 'sandbox_dev_inr_mo_1499',
        currency: 'INR',
        amountMinor: 149900, // ₹1,499.00/mo (pilot hypothesis)
        interval: 'month',
        taxNote: 'Pilot hypothesis pricing in sandbox mode. Applicable taxes calculated by payment provider upon go-live.',
      },
      {
        id: 'price_dev_inr_yr_v1',
        provider: 'sandbox_fake',
        providerPriceRef: 'sandbox_dev_inr_yr_14990',
        currency: 'INR',
        amountMinor: 1499000, // ₹14,990.00/yr
        interval: 'year',
        taxNote: 'Annual billing (sandbox hypothesis). Applicable taxes calculated by provider upon go-live.',
      },
      {
        id: 'price_dev_usd_mo_v1',
        provider: 'sandbox_fake',
        providerPriceRef: 'sandbox_dev_usd_mo_19',
        currency: 'USD',
        amountMinor: 1900, // $19.00/mo
        interval: 'month',
        taxNote: 'Pilot hypothesis pricing in sandbox mode. Applicable taxes calculated by provider upon go-live.',
      },
    ],
  },
  {
    id: 'plan_team',
    tier: 'team',
    name: 'Professional / Agency Team',
    summary: 'Multi-client agency projects, higher static audit capacity, audited gate overrides, and priority support.',
    planVersionId: 'pv_team_v1',
    versionNumber: 1,
    features: {
      androidStaticAudit: true,
      releaseComparison: true,
      ciGate: true,
      reportExportHtml: true,
      reportExportJson: true,
      runtimeDeviceLab: false,
      flutterSdkIngest: false,
      privateRunner: false,
    },
    plannedFeatures: [
      'Metered Android device lab minutes (P1 planned — not billed until enabled)',
      'Production observability & anomaly alerts (P1 planned)',
    ],
    quotas: {
      static_scans: 200,
      artifact_bytes: 10_000 * 1024 * 1024,
      device_minutes: 0,
      ai_inference_units: 0,
      telemetry_events: 0,
      storage_byte_days: 50_000 * 1024 * 1024,
      max_projects: 25,
      max_seats: 20,
      max_artifact_upload_bytes: 50 * 1024 * 1024,
      retention_days: 180,
    },
    prices: [
      {
        id: 'price_team_inr_mo_v1',
        provider: 'sandbox_fake',
        providerPriceRef: 'sandbox_team_inr_mo_9999',
        currency: 'INR',
        amountMinor: 999900, // ₹9,999.00/mo
        interval: 'month',
        taxNote: 'Pilot hypothesis pricing in sandbox mode. Applicable taxes calculated by provider upon go-live.',
      },
      {
        id: 'price_team_inr_yr_v1',
        provider: 'sandbox_fake',
        providerPriceRef: 'sandbox_team_inr_yr_99990',
        currency: 'INR',
        amountMinor: 9999000,
        interval: 'year',
        taxNote: 'Annual billing (sandbox hypothesis). Applicable taxes calculated by provider upon go-live.',
      },
      {
        id: 'price_team_usd_mo_v1',
        provider: 'sandbox_fake',
        providerPriceRef: 'sandbox_team_usd_mo_119',
        currency: 'USD',
        amountMinor: 11900,
        interval: 'month',
        taxNote: 'Pilot hypothesis pricing in sandbox mode. Applicable taxes calculated by provider upon go-live.',
      },
    ],
  },
  {
    id: 'plan_enterprise',
    tier: 'enterprise',
    name: 'Enterprise (Contract)',
    summary: 'Contract-defined quotas, audited governance, and planned private runner & SSO options via sales approval.',
    planVersionId: 'pv_enterprise_v1',
    versionNumber: 1,
    features: {
      androidStaticAudit: true,
      releaseComparison: true,
      ciGate: true,
      reportExportHtml: true,
      reportExportJson: true,
      runtimeDeviceLab: false,
      flutterSdkIngest: false,
      privateRunner: false,
    },
    plannedFeatures: [
      'Customer-hosted private runner (P2 planned)',
      'Enterprise SSO/SAML & custom data residency (P2 planned)',
    ],
    quotas: {
      static_scans: 1000,
      artifact_bytes: 50_000 * 1024 * 1024,
      device_minutes: 0,
      ai_inference_units: 0,
      telemetry_events: 0,
      storage_byte_days: 200_000 * 1024 * 1024,
      max_projects: 100,
      max_seats: 100,
      max_artifact_upload_bytes: 50 * 1024 * 1024,
      retention_days: 365,
    },
    prices: [],
  },
];

export const INITIAL_FEATURE_FLAGS = [
  {
    key: 'android_static_audit',
    description: 'Enable P0-B authorized Android APK static audit runner',
    enabled: true,
    rolloutScope: 'global',
  },
  {
    key: 'sandbox_billing_checkout',
    description: 'Enable test-mode sandbox subscription checkout (never processes real payments)',
    enabled: true,
    rolloutScope: 'global',
  },
  {
    key: 'flutter_sdk_ingest_preview',
    description: 'Planned P0/P1 Flutter SDK ingestion gateway (disabled until privacy review)',
    enabled: false,
    rolloutScope: 'disabled',
  },
  {
    key: 'android_runtime_lab',
    description: 'Planned P1 Android scripted device lab (disabled until runner isolation review)',
    enabled: false,
    rolloutScope: 'disabled',
  },
];

export async function seedCatalogAndFlags(db: DatabaseService): Promise<void> {
  for (const plan of INITIAL_PLANS) {
    await db.query(
      `INSERT INTO plan_catalog (id, tier, name, summary, is_pilot_hypothesis)
       VALUES ($1,$2,$3,$4,TRUE)
       ON CONFLICT (id) DO NOTHING`,
      [plan.id, plan.tier, plan.name, plan.summary],
    );
    await db.query(
      `INSERT INTO plan_versions (id, plan_id, version_number, features_json, planned_features_json, quotas_json, active)
       VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,TRUE)
       ON CONFLICT (id) DO NOTHING`,
      [
        plan.planVersionId,
        plan.id,
        plan.versionNumber,
        JSON.stringify(plan.features),
        JSON.stringify(plan.plannedFeatures),
        JSON.stringify(plan.quotas),
      ],
    );
    for (const price of plan.prices) {
      await db.query(
        `INSERT INTO price_versions (id, plan_version_id, provider, provider_price_ref, currency, amount_minor, billing_interval, tax_note, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)
         ON CONFLICT (id) DO NOTHING`,
        [
          price.id,
          plan.planVersionId,
          price.provider,
          price.providerPriceRef,
          price.currency,
          price.amountMinor,
          price.interval,
          price.taxNote,
        ],
      );
    }
  }

  for (const flag of INITIAL_FEATURE_FLAGS) {
    await db.query(
      `INSERT INTO feature_flags (key, description, enabled, rollout_scope, allowed_org_ids_json, cannot_bypass_safety)
       VALUES ($1,$2,$3,$4,'[]'::jsonb,TRUE)
       ON CONFLICT (key) DO NOTHING`,
      [flag.key, flag.description, flag.enabled, flag.rolloutScope],
    );
  }
}
