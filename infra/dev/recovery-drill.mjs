#!/usr/bin/env node
/**
 * AppSentinel AI — Synthetic Backup & Restore Recovery Drill (Section 33.3).
 * Verifies database + artifact storage snapshot, isolated restore, tenant isolation,
 * billing ledger reconciliation, and measured RTO without connecting to live payment
 * or production endpoints.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION_SQL = readFileSync(
  resolve('apps/api/src/db/migrations/001_initial.sql'),
  'utf8',
);

const BACKUP_TABLES = [
  'users',
  'organizations',
  'memberships',
  'plan_catalog',
  'plan_versions',
  'price_versions',
  'billing_accounts',
  'subscriptions',
  'entitlement_snapshots',
  'spending_policies',
  'usage_reservations',
  'usage_events',
  'invoices',
  'projects',
  'scopes',
  'artifacts',
  'releases',
  'audit_events',
];

async function runDrill() {
  const drillRoot = mkdtempSync(join(tmpdir(), 'appsentinel-dr-drill-'));
  const srcStorage = join(drillRoot, 'src-storage');
  const backupDir = join(drillRoot, 'backup');
  const dstStorage = join(drillRoot, 'dst-storage');

  const srcDb = new PGlite();
  const dstDb = new PGlite();

  try {
    await srcDb.waitReady;
    await dstDb.waitReady;
    await srcDb.exec(MIGRATION_SQL);
    await dstDb.exec(MIGRATION_SQL);

    // Seed two isolated synthetic tenants + verified billing ledger + artifact digest
    const orgA = '11111111-1111-4111-8111-111111111111';
    const orgB = '22222222-2222-4222-8222-222222222222';
    const userA = '33333333-3333-4333-8333-333333333333';

    await srcDb.query(
      `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, 'dr-a@synthetic.test', 'scrypt$salt$hash', 'DR User A')`,
      [userA],
    );
    await srcDb.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'DR Org A', 'dr-org-a'), ($2, 'DR Org B', 'dr-org-b')`, [
      orgA,
      orgB,
    ]);
    await srcDb.query(`INSERT INTO memberships (id, organization_id, user_id, role) VALUES ('44444444-4444-4444-8444-444444444444', $1, $2, 'owner')`, [
      orgA,
      userA,
    ]);
    await srcDb.query(
      `INSERT INTO usage_events (id, organization_id, meter, units, unit_cost_estimate_minor, idempotency_key, source_service)
       VALUES ('55555555-5555-4555-8555-555555555555', $1, 'static_scans', 3, 750, 'dr_evt_1', 'static_worker')`,
      [orgA],
    );
    await srcDb.query(
      `INSERT INTO audit_events (id, organization_id, actor_user_id, actor_role, action, resource_type, correlation_id)
       VALUES ('66666666-6666-4666-8666-666666666666', $1, $2, 'owner', 'dr.synthetic_seed', 'organization', 'cor_dr_1')`,
      [orgA, userA],
    );

    // Write synthetic artifact in source storage
    const artifactPayload = Buffer.from('PK\x03\x04SYNTHETIC_DR_ARTIFACT_BYTES');
    const artifactSha = createHash('sha256').update(artifactPayload).digest('hex');
    const srcOrgDir = join(srcStorage, `org_${orgA}`);
    cpSync(resolve('packages/rules/manifest.json'), join(drillRoot, 'manifest-check.json'));
    const { mkdirSync } = await import('node:fs');
    mkdirSync(srcOrgDir, { recursive: true });
    writeFileSync(join(srcOrgDir, 'art_sample.apk'), artifactPayload);

    // 1. Capture backup snapshot with SHA-256 checksums
    mkdirSync(backupDir, { recursive: true });
    const snapshot = {};
    for (const table of BACKUP_TABLES) {
      const res = await srcDb.query(`SELECT * FROM ${table}`);
      snapshot[table] = res.rows;
    }
    const snapshotJson = JSON.stringify(snapshot);
    const snapshotDigest = createHash('sha256').update(snapshotJson, 'utf8').digest('hex');
    writeFileSync(join(backupDir, 'db-snapshot.json'), snapshotJson, 'utf8');
    writeFileSync(
      join(backupDir, 'backup-manifest.json'),
      JSON.stringify({ snapshotDigest, artifactSha, capturedAt: new Date().toISOString() }, null, 2),
      'utf8',
    );
    cpSync(srcStorage, join(backupDir, 'storage'), { recursive: true });

    // 2. Restore into isolated clean target DB & storage, measuring elapsed RTO
    const restoreStart = performance.now();
    const loadedJson = readFileSync(join(backupDir, 'db-snapshot.json'), 'utf8');
    const loadedManifest = JSON.parse(readFileSync(join(backupDir, 'backup-manifest.json'), 'utf8'));
    assert.equal(createHash('sha256').update(loadedJson, 'utf8').digest('hex'), loadedManifest.snapshotDigest);

    const parsed = JSON.parse(loadedJson);
    for (const table of BACKUP_TABLES) {
      const rows = parsed[table] ?? [];
      for (const row of rows) {
        const cols = Object.keys(row);
        const vals = cols.map((c) => {
          const v = row[c];
          if (v !== null && typeof v === 'object') return JSON.stringify(v);
          return v;
        });
        const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(',');
        await dstDb.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${placeholders})`, vals);
      }
    }
    cpSync(join(backupDir, 'storage'), dstStorage, { recursive: true });
    const elapsedMs = Math.round(performance.now() - restoreStart);

    // 3. Verify tenant segregation, usage ledger integrity, audit log, and artifact SHA-256
    const restoredUsageA = await dstDb.query('SELECT SUM(units)::int AS u FROM usage_events WHERE organization_id = $1', [orgA]);
    const restoredUsageB = await dstDb.query('SELECT COALESCE(SUM(units),0)::int AS u FROM usage_events WHERE organization_id = $1', [orgB]);
    assert.equal(restoredUsageA.rows[0].u, 3);
    assert.equal(restoredUsageB.rows[0].u, 0);

    const restoredAudit = await dstDb.query('SELECT COUNT(*)::int AS cnt FROM audit_events WHERE organization_id = $1', [orgA]);
    assert.equal(restoredAudit.rows[0].cnt, 1);

    const restoredBytes = readFileSync(join(dstStorage, `org_${orgA}`, 'art_sample.apk'));
    assert.equal(createHash('sha256').update(restoredBytes).digest('hex'), artifactSha);

    console.log(
      `Recovery drill PASSED: verified DB snapshot SHA-256, tenant segregation, usage ledger (3 units), audit trail, and artifact digest in ${elapsedMs}ms (sandbox isolated, zero live endpoints).`,
    );
  } finally {
    await srcDb.close();
    await dstDb.close();
    rmSync(drillRoot, { recursive: true, force: true });
  }
}

runDrill().catch((err) => {
  console.error('Recovery drill FAILED:', err);
  process.exit(1);
});
