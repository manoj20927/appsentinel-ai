import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WorkerScanResultSchema,
  type CoverageStatus,
  type FindingStatus,
  type RunState,
  type ScopeEnvironment,
} from '@appsentinel/contracts';
import { compareReleases, evaluateReleaseGate, type PolicyCoverageInput, type PolicyFindingInput } from '@appsentinel/policy';
import { buildRedactedHtmlReport, buildRedactedJsonReport } from '@appsentinel/reporting';
import { getRulesetPaths, loadVerifiedRuleset, redactSensitiveText } from '@appsentinel/rules';
import { DatabaseService } from '../db/database.service.js';
import { AuthService, type AuthUser } from '../auth/auth.service.js';
import { BillingService } from '../billing/billing.service.js';
import { AuditService } from '../audit/audit.service.js';
import { StorageService } from '../storage/storage.service.js';
import { newUuid } from '../common/crypto.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function findRepoRoot(): string {
  // Works from both src/scans and dist/scans inside apps/api
  let cur = resolve(__dirname);
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(cur, 'workers', 'static', 'analyzer.py'))) {
      return cur;
    }
    cur = dirname(cur);
  }
  return resolve(process.cwd());
}

export interface RunEventBroadcast {
  runId: string;
  organizationId: string;
  eventType: string;
  state: RunState;
  message: string;
  createdAt: string;
}

@Injectable()
export class ScansService {
  public readonly events = new EventEmitter();
  private readonly activeProcesses = new Map<string, ChildProcess>();
  private readonly repoRoot: string;

  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {
    this.repoRoot = findRepoRoot();
    this.events.setMaxListeners(100);
  }

  // ---- Projects ----

  async createProject(
    actor: AuthUser,
    organizationId: string,
    input: {
      name: string;
      platform: string;
      framework: string;
      packageIdentifier: string;
      defaultEnvironment: ScopeEnvironment;
    },
  ) {
    const role = await this.auth.assertOrgRole(actor, organizationId, ['owner', 'developer', 'security_reviewer', 'release_manager']);
    const entitlement = await this.billing.getActiveEntitlement(organizationId);
    const countRes = await this.db.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM projects WHERE organization_id = $1',
      [organizationId],
    );
    if (Number(countRes.rows[0]?.cnt ?? 0) >= entitlement.quotas.max_projects) {
      throw new ForbiddenException({
        dimension: 'usage_budget',
        code: 'MAX_PROJECTS_REACHED',
        message: `Plan limit of ${entitlement.quotas.max_projects} project(s) reached for this organization.`,
        recommendedAction: 'Upgrade plan or remove unused projects before creating another.',
      });
    }

    const projectId = newUuid();
    await this.db.query(
      `INSERT INTO projects (id, organization_id, name, platform, framework, package_identifier, default_environment)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        projectId,
        organizationId,
        input.name.trim(),
        input.platform,
        input.framework,
        input.packageIdentifier.trim(),
        input.defaultEnvironment,
      ],
    );

    await this.audit.record({
      organizationId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'project.created',
      resourceType: 'project',
      resourceId: projectId,
      details: { name: input.name.trim(), packageIdentifier: input.packageIdentifier.trim() },
    });

    return this.getProject(actor, projectId);
  }

  async listProjects(actor: AuthUser, organizationId: string) {
    await this.auth.assertOrgRole(actor, organizationId);
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      name: string;
      platform: string;
      framework: string;
      package_identifier: string;
      default_environment: ScopeEnvironment;
      created_at: Date | string;
    }>('SELECT * FROM projects WHERE organization_id = $1 ORDER BY created_at DESC', [organizationId]);

    const projects = [];
    for (const p of res.rows) {
      const latestRelease = await this.db.query<{ id: string; version_name: string; build_number: string }>(
        'SELECT id, version_name, build_number FROM releases WHERE project_id = $1 AND organization_id = $2 ORDER BY created_at DESC LIMIT 1',
        [p.id, organizationId],
      );
      const latestRun = await this.db.query<{ id: string; status: RunState; created_at: Date | string }>(
        'SELECT id, status, created_at FROM runs WHERE project_id = $1 AND organization_id = $2 ORDER BY created_at DESC LIMIT 1',
        [p.id, organizationId],
      );
      projects.push({
        id: p.id,
        organizationId: p.organization_id,
        name: p.name,
        platform: p.platform,
        framework: p.framework,
        packageIdentifier: p.package_identifier,
        defaultEnvironment: p.default_environment,
        createdAt: new Date(p.created_at).toISOString(),
        latestRelease: latestRelease.rows[0]
          ? {
              id: latestRelease.rows[0].id,
              versionName: latestRelease.rows[0].version_name,
              buildNumber: latestRelease.rows[0].build_number,
            }
          : null,
        latestRun: latestRun.rows[0]
          ? {
              id: latestRun.rows[0].id,
              status: latestRun.rows[0].status,
              createdAt: new Date(latestRun.rows[0].created_at).toISOString(),
            }
          : null,
      });
    }
    return projects;
  }

  async getProject(actor: AuthUser, projectId: string) {
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      name: string;
      platform: string;
      framework: string;
      package_identifier: string;
      default_environment: ScopeEnvironment;
      created_at: Date | string;
    }>('SELECT * FROM projects WHERE id = $1', [projectId]);
    const p = res.rows[0];
    if (!p) throw new NotFoundException('Project not found.');
    await this.auth.assertOrgRole(actor, p.organization_id);
    return {
      id: p.id,
      organizationId: p.organization_id,
      name: p.name,
      platform: p.platform,
      framework: p.framework,
      packageIdentifier: p.package_identifier,
      defaultEnvironment: p.default_environment,
      createdAt: new Date(p.created_at).toISOString(),
    };
  }

  // ---- Scopes (Section 9 control #1) ----

  async createScope(
    actor: AuthUser,
    projectId: string,
    input: {
      environment: ScopeEnvironment;
      packageIdentifier: string;
      allowedDomains: string[];
      allowPrivateStaticAudit: boolean;
      ownerAttestation: string;
      expiresAt: string;
    },
  ) {
    const project = await this.getProject(actor, projectId);
    const role = await this.auth.assertOrgRole(actor, project.organizationId, [
      'owner',
      'security_reviewer',
      'release_manager',
    ]);

    const expiry = new Date(input.expiresAt);
    if (Number.isNaN(expiry.getTime()) || expiry <= new Date()) {
      throw new BadRequestException('Scope expiry must be a valid future timestamp.');
    }

    // Security invariant: public_insight mode can NEVER activate private static/dynamic probing
    const effectivePrivateAudit =
      input.environment === 'public_insight' ? false : Boolean(input.allowPrivateStaticAudit);

    const scopeId = newUuid();
    await this.db.query(
      `INSERT INTO scopes (
        id, organization_id, project_id, environment, package_identifier,
        allowed_domains_json, allow_private_static_audit, owner_attestation,
        verified_by_user_id, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
      [
        scopeId,
        project.organizationId,
        project.id,
        input.environment,
        input.packageIdentifier.trim(),
        JSON.stringify(input.allowedDomains),
        effectivePrivateAudit,
        input.ownerAttestation.trim(),
        actor.id,
        expiry.toISOString(),
      ],
    );

    await this.audit.record({
      organizationId: project.organizationId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'scope.created',
      resourceType: 'scope',
      resourceId: scopeId,
      details: {
        environment: input.environment,
        packageIdentifier: input.packageIdentifier.trim(),
        allowPrivateStaticAudit: effectivePrivateAudit,
        expiresAt: expiry.toISOString(),
      },
    });

    return {
      id: scopeId,
      organizationId: project.organizationId,
      projectId: project.id,
      environment: input.environment,
      packageIdentifier: input.packageIdentifier.trim(),
      allowedDomains: input.allowedDomains,
      allowPrivateStaticAudit: effectivePrivateAudit,
      ownerAttestation: input.ownerAttestation.trim(),
      expiresAt: expiry.toISOString(),
      revokedAt: null,
    };
  }

  async listScopes(actor: AuthUser, projectId: string) {
    const project = await this.getProject(actor, projectId);
    const res = await this.db.query<{
      id: string;
      environment: ScopeEnvironment;
      package_identifier: string;
      allowed_domains_json: string[];
      allow_private_static_audit: boolean;
      owner_attestation: string;
      expires_at: Date | string;
      revoked_at: Date | string | null;
      created_at: Date | string;
    }>(
      'SELECT * FROM scopes WHERE organization_id = $1 AND project_id = $2 ORDER BY created_at DESC',
      [project.organizationId, project.id],
    );
    return res.rows.map((s) => ({
      id: s.id,
      organizationId: project.organizationId,
      projectId: project.id,
      environment: s.environment,
      packageIdentifier: s.package_identifier,
      allowedDomains: s.allowed_domains_json,
      allowPrivateStaticAudit: s.allow_private_static_audit,
      ownerAttestation: s.owner_attestation,
      expiresAt: new Date(s.expires_at).toISOString(),
      revokedAt: s.revoked_at ? new Date(s.revoked_at).toISOString() : null,
      createdAt: new Date(s.created_at).toISOString(),
    }));
  }

  // ---- Quarantined Artifacts ----

  async createUploadSession(
    actor: AuthUser,
    projectId: string,
    input: { fileName: string; contentType: string; expectedSizeBytes: number },
  ) {
    const project = await this.getProject(actor, projectId);
    const role = await this.auth.assertOrgRole(actor, project.organizationId, [
      'owner',
      'developer',
      'security_reviewer',
      'qa_engineer',
      'release_manager',
    ]);

    const cleanFileName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!cleanFileName.toLowerCase().endsWith('.apk')) {
      throw new BadRequestException('P0-B static audit currently accepts Android .apk packages only.');
    }

    const entitlement = await this.billing.getActiveEntitlement(project.organizationId);
    const policy = await this.billing.getSpendingPolicy(project.organizationId);
    const maxBytes = Math.min(
      entitlement.quotas.max_artifact_upload_bytes,
      policy.maxArtifactBytesPerScan ?? entitlement.quotas.max_artifact_upload_bytes,
      Number(process.env.STATIC_WORKER_MAX_UPLOAD_BYTES ?? 52_428_800),
    );
    if (input.expectedSizeBytes > maxBytes) {
      throw new ForbiddenException({
        dimension: 'usage_budget',
        code: 'ARTIFACT_SIZE_CAP_EXCEEDED',
        message: `Expected artifact size (${input.expectedSizeBytes} bytes) exceeds allowed limit (${maxBytes} bytes).`,
        recommendedAction: 'Upload a smaller package or upgrade plan/spending cap.',
      });
    }

    const artifactId = newUuid();
    const storageKey = this.storage.buildArtifactStorageKey(project.organizationId, artifactId);
    const retentionExpires = new Date(
      Date.now() + entitlement.quotas.retention_days * 24 * 60 * 60_000,
    ).toISOString();

    await this.db.query(
      `INSERT INTO artifacts (
        id, organization_id, project_id, file_name, content_type,
        expected_size_bytes, storage_key, quarantine_status,
        retention_expires_at, uploaded_by_user_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,'UPLOAD_PENDING',$8,$9)`,
      [
        artifactId,
        project.organizationId,
        project.id,
        cleanFileName,
        input.contentType,
        input.expectedSizeBytes,
        storageKey,
        retentionExpires,
        actor.id,
      ],
    );

    await this.audit.record({
      organizationId: project.organizationId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'artifact.upload_session_created',
      resourceType: 'artifact',
      resourceId: artifactId,
      details: { fileName: cleanFileName, expectedSizeBytes: input.expectedSizeBytes },
    });

    return {
      artifactId,
      uploadPath: `/v1/artifacts/${artifactId}/upload`,
      completePath: `/v1/artifacts/${artifactId}/complete`,
      maxBytes,
      retentionExpiresAt: retentionExpires,
    };
  }

  async uploadArtifactContent(actor: AuthUser, artifactId: string, body: Buffer) {
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      expected_size_bytes: string;
      storage_key: string;
      quarantine_status: string;
    }>('SELECT id, organization_id, expected_size_bytes, storage_key, quarantine_status FROM artifacts WHERE id = $1', [
      artifactId,
    ]);
    const art = res.rows[0];
    if (!art) throw new NotFoundException('Artifact upload session not found.');
    await this.auth.assertOrgRole(actor, art.organization_id, [
      'owner',
      'developer',
      'security_reviewer',
      'qa_engineer',
      'release_manager',
    ]);
    if (art.quarantine_status !== 'UPLOAD_PENDING') {
      throw new ConflictException(`Artifact upload already finalized (status=${art.quarantine_status}).`);
    }
    const maxBytes = Number(process.env.STATIC_WORKER_MAX_UPLOAD_BYTES ?? 52_428_800);
    if (!body || body.length === 0 || body.length > maxBytes) {
      throw new BadRequestException(`Uploaded payload must be between 1 byte and ${maxBytes} bytes.`);
    }

    const written = this.storage.writeArtifact(art.storage_key, body);
    await this.db.query(
      'UPDATE artifacts SET actual_size_bytes = $1, sha256 = $2 WHERE id = $3',
      [written.sizeBytes, written.sha256, artifactId],
    );
    return {
      artifactId,
      actualSizeBytes: written.sizeBytes,
      sha256: written.sha256,
      quarantineStatus: 'UPLOAD_PENDING',
    };
  }

  async completeArtifactUpload(actor: AuthUser, artifactId: string) {
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      file_name: string;
      storage_key: string;
      actual_size_bytes: string | null;
      sha256: string | null;
      quarantine_status: string;
    }>('SELECT * FROM artifacts WHERE id = $1', [artifactId]);
    const art = res.rows[0];
    if (!art) throw new NotFoundException('Artifact not found.');
    const role = await this.auth.assertOrgRole(actor, art.organization_id, [
      'owner',
      'developer',
      'security_reviewer',
      'qa_engineer',
      'release_manager',
    ]);

    const st = this.storage.statArtifact(art.storage_key);
    if (!st.exists || !art.sha256) {
      throw new BadRequestException('Artifact bytes have not been uploaded yet.');
    }

    // Basic ZIP magic pre-validation at API quarantine boundary (worker runs full central directory inspection)
    const header = this.storage.readHeaderBytes(art.storage_key, 4);
    const isZipMagic =
      header.length >= 4 &&
      header[0] === 0x50 &&
      header[1] === 0x4b &&
      (header[2] === 0x03 || header[2] === 0x05);

    if (!isZipMagic) {
      const reason = 'Quarantine pre-check rejected artifact: missing valid APK/ZIP magic header.';
      await this.db.query(
        `UPDATE artifacts SET quarantine_status = 'REJECTED', rejection_reason = $1, completed_at = NOW()
         WHERE id = $2`,
        [reason, artifactId],
      );
      this.storage.deleteArtifact(art.storage_key);
      await this.audit.record({
        organizationId: art.organization_id,
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'artifact.quarantine_rejected',
        resourceType: 'artifact',
        resourceId: artifactId,
        details: { reason },
      });
      throw new BadRequestException({
        dimension: 'operational_safety',
        code: 'QUARANTINE_REJECTED',
        message: reason,
      });
    }

    await this.db.query(
      `UPDATE artifacts SET quarantine_status = 'QUARANTINED_OK', completed_at = NOW() WHERE id = $1`,
      [artifactId],
    );

    await this.audit.record({
      organizationId: art.organization_id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'artifact.quarantined_ok',
      resourceType: 'artifact',
      resourceId: artifactId,
      details: { sha256: art.sha256, actualSizeBytes: st.sizeBytes },
    });

    return {
      artifactId,
      organizationId: art.organization_id,
      projectId: art.project_id,
      fileName: art.file_name,
      sha256: art.sha256,
      actualSizeBytes: st.sizeBytes,
      quarantineStatus: 'QUARANTINED_OK',
    };
  }

  // ---- Releases ----

  async createRelease(
    actor: AuthUser,
    projectId: string,
    input: {
      artifactId: string;
      versionName?: string;
      buildNumber?: string;
      environment: ScopeEnvironment;
      gitCommitSha?: string;
      notes?: string;
    },
  ) {
    const project = await this.getProject(actor, projectId);
    const role = await this.auth.assertOrgRole(actor, project.organizationId, [
      'owner',
      'developer',
      'security_reviewer',
      'qa_engineer',
      'release_manager',
    ]);

    const artRes = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      sha256: string | null;
      quarantine_status: string;
    }>('SELECT id, organization_id, project_id, sha256, quarantine_status FROM artifacts WHERE id = $1', [
      input.artifactId,
    ]);
    const art = artRes.rows[0];
    if (!art || art.organization_id !== project.organizationId || art.project_id !== project.id) {
      throw new NotFoundException('Quarantined artifact not found in this project.');
    }
    if (art.quarantine_status !== 'QUARANTINED_OK' || !art.sha256) {
      throw new BadRequestException(
        `Artifact must pass quarantine validation before creating a release (status=${art.quarantine_status}).`,
      );
    }

    const releaseId = newUuid();
    const versionName = input.versionName?.trim() || 'pending-manifest';
    const buildNumber = input.buildNumber?.trim() || '0';

    await this.db.query(
      `INSERT INTO releases (
        id, organization_id, project_id, artifact_id, version_name, build_number,
        artifact_sha256, environment, git_commit_sha, notes, created_by_user_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        releaseId,
        project.organizationId,
        project.id,
        art.id,
        versionName,
        buildNumber,
        art.sha256,
        input.environment,
        input.gitCommitSha ?? null,
        input.notes ?? null,
        actor.id,
      ],
    );

    await this.audit.record({
      organizationId: project.organizationId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'release.created',
      resourceType: 'release',
      resourceId: releaseId,
      details: { versionName, buildNumber, artifactSha256: art.sha256 },
    });

    return {
      id: releaseId,
      organizationId: project.organizationId,
      projectId: project.id,
      artifactId: art.id,
      versionName,
      buildNumber,
      artifactSha256: art.sha256,
      environment: input.environment,
      gitCommitSha: input.gitCommitSha ?? null,
      notes: input.notes ?? null,
    };
  }

  async listReleases(actor: AuthUser, projectId: string) {
    const project = await this.getProject(actor, projectId);
    const res = await this.db.query<{
      id: string;
      artifact_id: string;
      version_name: string;
      build_number: string;
      artifact_sha256: string;
      environment: ScopeEnvironment;
      git_commit_sha: string | null;
      notes: string | null;
      created_at: Date | string;
    }>(
      'SELECT * FROM releases WHERE organization_id = $1 AND project_id = $2 ORDER BY created_at DESC',
      [project.organizationId, project.id],
    );

    const out = [];
    for (const r of res.rows) {
      const latestRun = await this.db.query<{ id: string; status: RunState; completed_at: Date | string | null }>(
        'SELECT id, status, completed_at FROM runs WHERE release_id = $1 AND organization_id = $2 ORDER BY created_at DESC LIMIT 1',
        [r.id, project.organizationId],
      );
      let gateDecision: string | null = null;
      if (latestRun.rows[0]) {
        const gate = await this.computeGateForRelease(project.organizationId, r.id);
        gateDecision = gate.effectiveDecision;
      }
      out.push({
        id: r.id,
        organizationId: project.organizationId,
        projectId: project.id,
        artifactId: r.artifact_id,
        versionName: r.version_name,
        buildNumber: r.build_number,
        artifactSha256: r.artifact_sha256,
        environment: r.environment,
        gitCommitSha: r.git_commit_sha,
        notes: r.notes,
        createdAt: new Date(r.created_at).toISOString(),
        latestRun: latestRun.rows[0]
          ? {
              id: latestRun.rows[0].id,
              status: latestRun.rows[0].status,
              completedAt: latestRun.rows[0].completed_at
                ? new Date(latestRun.rows[0].completed_at).toISOString()
                : null,
            }
          : null,
        gateDecision,
      });
    }
    return out;
  }

  // ---- Runs & Isolated Static Worker Execution ----

  private async appendRunEvent(
    organizationId: string,
    runId: string,
    eventType: string,
    state: RunState,
    message: string,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db.query(
      `INSERT INTO run_events (id, organization_id, run_id, event_type, message, state)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [newUuid(), organizationId, runId, eventType, message, state],
    );
    const evt: RunEventBroadcast = { runId, organizationId, eventType, state, message, createdAt: now };
    this.events.emit(`run:${runId}`, evt);
  }

  async createRun(
    actor: AuthUser,
    releaseId: string,
    input: { scopeId: string; modules: string[]; disabledRuleIds?: string[]; idempotencyKey?: string },
  ) {
    const relRes = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      artifact_id: string;
      artifact_sha256: string;
      storage_key: string;
      actual_size_bytes: string;
      quarantine_status: string;
      package_identifier: string;
    }>(
      `SELECT r.id, r.organization_id, r.project_id, r.artifact_id, r.artifact_sha256,
              a.storage_key, a.actual_size_bytes, a.quarantine_status, p.package_identifier
       FROM releases r
       JOIN artifacts a ON a.id = r.artifact_id
       JOIN projects p ON p.id = r.project_id
       WHERE r.id = $1`,
      [releaseId],
    );
    const rel = relRes.rows[0];
    if (!rel) throw new NotFoundException('Release not found.');

    // Dimension 1: Identity & Role
    const role = await this.auth.assertOrgRole(actor, rel.organization_id, [
      'owner',
      'developer',
      'security_reviewer',
      'qa_engineer',
      'release_manager',
    ]);

    // Check operational feature flag (safety controls cannot be bypassed, only disabled)
    const flagRes = await this.db.query<{ enabled: boolean; rollout_scope: string; allowed_org_ids_json: string[] }>(
      "SELECT enabled, rollout_scope, allowed_org_ids_json FROM feature_flags WHERE key = 'android_static_audit'",
    );
    const flag = flagRes.rows[0];
    if (flag && (!flag.enabled || flag.rollout_scope === 'disabled')) {
      throw new ForbiddenException({
        dimension: 'operational_safety',
        code: 'SCANNER_TEMPORARILY_PAUSED',
        message: 'Static scanner execution is currently paused by platform operations.',
        recommendedAction: 'Check service status or retry once maintenance completes.',
      });
    }

    // Dimension 2: Target Scope Authorization
    const scopeRes = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      environment: ScopeEnvironment;
      package_identifier: string;
      allow_private_static_audit: boolean;
      expires_at: Date | string;
      revoked_at: Date | string | null;
    }>('SELECT * FROM scopes WHERE id = $1', [input.scopeId]);
    const scope = scopeRes.rows[0];
    if (!scope || scope.organization_id !== rel.organization_id || scope.project_id !== rel.project_id) {
      throw new ForbiddenException({
        dimension: 'target_scope',
        code: 'SCOPE_NOT_FOUND',
        message: 'Authorized scope does not exist for this project.',
        recommendedAction: 'Create and verify an authorized testing scope for this project first.',
      });
    }
    if (scope.revoked_at) {
      throw new ForbiddenException({
        dimension: 'target_scope',
        code: 'SCOPE_REVOKED',
        message: 'This target scope has been revoked.',
        recommendedAction: 'Issue a new authorized scope before scanning.',
      });
    }
    if (new Date(scope.expires_at) <= new Date()) {
      throw new ForbiddenException({
        dimension: 'target_scope',
        code: 'SCOPE_EXPIRED',
        message: 'Target scope authorization has expired.',
        recommendedAction: 'Renew authorization scope with updated expiry before launching a scan.',
      });
    }
    if (scope.environment === 'public_insight' || !scope.allow_private_static_audit) {
      throw new ForbiddenException({
        dimension: 'target_scope',
        code: 'PUBLIC_MODE_PRIVATE_SCAN_DENIED',
        message:
          'Public listing insight mode cannot trigger private static or dynamic security audits. Verified owner build authorization is required.',
        recommendedAction: 'Create a staging or development scope with verified owner attestation.',
      });
    }

    // Dimension 5: Operational safety check on artifact
    if (rel.quarantine_status !== 'QUARANTINED_OK') {
      throw new BadRequestException({
        dimension: 'operational_safety',
        code: 'ARTIFACT_NOT_QUARANTINED',
        message: `Artifact status (${rel.quarantine_status}) is not eligible for scanning.`,
        recommendedAction: 'Upload and validate a clean APK artifact.',
      });
    }

    const idempotencyKey = input.idempotencyKey ?? `run_${releaseId}_${newUuid()}`;
    const existingRun = await this.db.query<{ id: string; status: RunState }>(
      'SELECT id, status FROM runs WHERE idempotency_key = $1 AND organization_id = $2',
      [idempotencyKey, rel.organization_id],
    );
    if (existingRun.rows[0]) {
      return this.getRun(actor, existingRun.rows[0].id);
    }

    const runId = newUuid();

    // Dimension 3 & 4: Entitlement + Atomic Quota/Spending Cap Reservation
    const { reservationId } = await this.billing.reserveStaticScanUsage({
      organizationId: rel.organization_id,
      artifactSizeBytes: Number(rel.actual_size_bytes),
      idempotencyKey,
      resourceRef: runId,
    });

    await this.db.query(
      `INSERT INTO runs (
        id, organization_id, project_id, release_id, scope_id, status,
        modules_json, disabled_rules_json, idempotency_key, reservation_id,
        triggered_by_user_id
      ) VALUES ($1,$2,$3,$4,$5,'QUEUED',$6::jsonb,$7::jsonb,$8,$9,$10)`,
      [
        runId,
        rel.organization_id,
        rel.project_id,
        rel.id,
        scope.id,
        JSON.stringify(input.modules),
        JSON.stringify(input.disabledRuleIds ?? []),
        idempotencyKey,
        reservationId,
        actor.id,
      ],
    );

    await this.appendRunEvent(
      rel.organization_id,
      runId,
      'run.queued',
      'QUEUED',
      'Entitlement, authorized scope, and usage reservation verified. Queued for isolated static worker.',
    );

    await this.audit.record({
      organizationId: rel.organization_id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'run.created',
      resourceType: 'run',
      resourceId: runId,
      details: {
        releaseId: rel.id,
        scopeId: scope.id,
        reservationId,
        disabledRuleIds: input.disabledRuleIds ?? [],
      },
    });

    // Execute isolated static worker asynchronously so SSE and cancellation work cleanly
    void this.executeStaticWorker({
      runId,
      organizationId: rel.organization_id,
      projectId: rel.project_id,
      releaseId: rel.id,
      storageKey: rel.storage_key,
      expectedPackage: scope.package_identifier,
      disabledRuleIds: input.disabledRuleIds ?? [],
      idempotencyKey,
      actualSizeBytes: Number(rel.actual_size_bytes),
    });

    return this.getRun(actor, runId);
  }

  async executeStaticWorker(params: {
    runId: string;
    organizationId: string;
    projectId: string;
    releaseId: string;
    storageKey: string;
    expectedPackage: string;
    disabledRuleIds: string[];
    idempotencyKey: string;
    actualSizeBytes: number;
  }): Promise<void> {
    try {
      const checkCancel = await this.db.query<{ status: RunState }>('SELECT status FROM runs WHERE id = $1', [
        params.runId,
      ]);
      if (checkCancel.rows[0]?.status === 'CANCELLED') {
        await this.billing.releaseStaticScanUsage(params.organizationId, params.idempotencyKey);
        return;
      }

      await this.db.query("UPDATE runs SET status = 'RUNNING', started_at = NOW() WHERE id = $1", [params.runId]);
      await this.appendRunEvent(
        params.organizationId,
        params.runId,
        'run.running',
        'RUNNING',
        'Executing isolated Android static analyzer (no network, no DB credentials).',
      );

      const workerScript = join(this.repoRoot, 'workers', 'static', 'analyzer.py');
      const { rulesPath, manifestPath } = getRulesetPaths();
      const artifactPath = this.storage.resolveSafePath(params.storageKey);
      const pythonBin = process.env.STATIC_WORKER_PYTHON ?? 'python3';
      const timeoutMs = Number(process.env.STATIC_WORKER_TIMEOUT_MS ?? 20_000);

      const args = [
        workerScript,
        '--artifact',
        artifactPath,
        '--rules',
        rulesPath,
        '--manifest',
        manifestPath,
        '--expected-package',
        params.expectedPackage,
      ];
      if (params.disabledRuleIds.length > 0) {
        args.push('--disabled-rules', params.disabledRuleIds.join(','));
      }

      const rawOutput = await new Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean }>(
        (resolvePromise) => {
          // Strict minimal environment: NEVER pass DATABASE_URL, SESSION_SECRET, or billing secrets to worker
          const child = spawn(pythonBin, args, {
            env: {
              PATH: process.env.PATH ?? '/usr/bin:/bin:/opt/homebrew/bin',
              PYTHONDONTWRITEBYTECODE: '1',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          this.activeProcesses.set(params.runId, child);

          let stdout = '';
          let stderr = '';
          let timedOut = false;

          const timer = setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            setTimeout(() => child.kill('SIGKILL'), 1500).unref();
          }, timeoutMs);

          child.stdout.on('data', (chunk: Buffer) => {
            if (stdout.length < 2 * 1024 * 1024) stdout += chunk.toString('utf8');
          });
          child.stderr.on('data', (chunk: Buffer) => {
            if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
          });

          child.on('close', (code) => {
            clearTimeout(timer);
            this.activeProcesses.delete(params.runId);
            resolvePromise({ stdout, stderr, exitCode: code, timedOut });
          });

          child.on('error', (err) => {
            clearTimeout(timer);
            this.activeProcesses.delete(params.runId);
            resolvePromise({ stdout, stderr: err.message, exitCode: 1, timedOut });
          });
        },
      );

      // Re-check if user cancelled while worker was running
      const afterState = await this.db.query<{ status: RunState }>('SELECT status FROM runs WHERE id = $1', [
        params.runId,
      ]);
      if (afterState.rows[0]?.status === 'CANCELLED') {
        await this.billing.releaseStaticScanUsage(params.organizationId, params.idempotencyKey);
        return;
      }

      if (rawOutput.timedOut) {
        await this.markRunFailed(
          params.organizationId,
          params.runId,
          params.idempotencyKey,
          `Isolated static worker exceeded timeout (${timeoutMs}ms).`,
        );
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawOutput.stdout);
      } catch {
        await this.markRunFailed(
          params.organizationId,
          params.runId,
          params.idempotencyKey,
          `Static worker exited (${rawOutput.exitCode}) without valid JSON output.`,
        );
        return;
      }

      const validated = WorkerScanResultSchema.safeParse(parsedJson);
      if (!validated.success) {
        await this.markRunFailed(
          params.organizationId,
          params.runId,
          params.idempotencyKey,
          'Static worker output failed strict contract validation.',
        );
        return;
      }

      const result = validated.data;
      await this.db.query("UPDATE runs SET status = 'REPORTING' WHERE id = $1", [params.runId]);
      await this.appendRunEvent(
        params.organizationId,
        params.runId,
        'run.reporting',
        'REPORTING',
        'Normalizing findings, verifying second-pass redaction, and persisting coverage records.',
      );

      await this.db.withTransaction(async (tx) => {
        // Persist coverage records
        for (const cov of result.coverage) {
          await tx.query(
            `INSERT INTO coverage_records (id, organization_id, run_id, rule_id, rule_version, status, reason)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [newUuid(), params.organizationId, params.runId, cov.ruleId, cov.ruleVersion, cov.status, cov.reason],
          );
        }

        // Persist redacted findings (second-pass defense-in-depth redaction)
        for (const f of result.findings) {
          await tx.query(
            `INSERT INTO findings (
              id, organization_id, project_id, release_id, run_id,
              rule_id, rule_version, category, standard_control_refs_json,
              severity, confidence, status, title, summary, affected_component,
              source_location, expected_behavior, observed_behavior,
              evidence_redacted, remediation, impact_rationale, fingerprint
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,'open',$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
            [
              newUuid(),
              params.organizationId,
              params.projectId,
              params.releaseId,
              params.runId,
              f.ruleId,
              f.ruleVersion,
              f.category,
              JSON.stringify(f.standardControlRefs),
              f.severity,
              f.confidence,
              f.title,
              redactSensitiveText(f.summary),
              f.affectedComponent,
              f.sourceLocation,
              f.expectedBehavior,
              redactSensitiveText(f.observedBehavior),
              redactSensitiveText(f.evidenceRedacted),
              f.remediation,
              f.impactRationale,
              f.fingerprint,
            ],
          );
        }

        // Enrich release version/build from true manifest facts if release used placeholder
        if (result.metadata?.versionName) {
          await tx.query(
            `UPDATE releases
             SET version_name = CASE WHEN version_name = 'pending-manifest' THEN $1::text ELSE version_name END,
                 build_number = CASE WHEN build_number = '0' AND $2::text IS NOT NULL THEN $2::text ELSE build_number END
             WHERE id = $3`,
            [result.metadata.versionName, result.metadata.versionCode ?? null, params.releaseId],
          );
        }

        await tx.query(
          `UPDATE runs
           SET status = $1,
               scanner_name = $2,
               scanner_version = $3,
               ruleset_version = $4,
               ruleset_digest_sha256 = $5,
               metadata_json = $6::jsonb,
               limitations_json = $7::jsonb,
               rejection_reason = $8,
               completed_at = NOW()
           WHERE id = $9`,
          [
            result.status,
            result.scannerName,
            result.scannerVersion,
            result.rulesetVersion,
            result.rulesetDigestSha256,
            result.metadata ? JSON.stringify(result.metadata) : null,
            JSON.stringify(result.limitations),
            result.rejectionReason,
            params.runId,
          ],
        );
      });

      if (result.status === 'COMPLETED' || result.status === 'PARTIAL') {
        await this.billing.settleStaticScanUsage({
          organizationId: params.organizationId,
          idempotencyKey: params.idempotencyKey,
          actualBytes: result.metadata?.fileSizeBytes ?? params.actualSizeBytes,
          durationMs: result.durationMs,
        });
      } else {
        await this.billing.releaseStaticScanUsage(params.organizationId, params.idempotencyKey);
      }

      await this.appendRunEvent(
        params.organizationId,
        params.runId,
        `run.${result.status.toLowerCase()}`,
        result.status,
        result.rejectionReason
          ? `Run ended in ${result.status}: ${result.rejectionReason}`
          : `Static scan finished (${result.status}) with ${result.findings.length} finding(s) across ${result.coverage.length} rule(s).`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected worker orchestration error';
      await this.markRunFailed(params.organizationId, params.runId, params.idempotencyKey, msg);
    }
  }

  private async markRunFailed(
    organizationId: string,
    runId: string,
    idempotencyKey: string,
    reason: string,
  ): Promise<void> {
    await this.db.query(
      "UPDATE runs SET status = 'FAILED', rejection_reason = $1, completed_at = NOW() WHERE id = $2",
      [redactSensitiveText(reason), runId],
    );
    await this.billing.releaseStaticScanUsage(organizationId, idempotencyKey);
    await this.appendRunEvent(organizationId, runId, 'run.failed', 'FAILED', redactSensitiveText(reason));
  }

  async cancelRun(actor: AuthUser, runId: string) {
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      status: RunState;
      idempotency_key: string;
    }>('SELECT id, organization_id, status, idempotency_key FROM runs WHERE id = $1', [runId]);
    const run = res.rows[0];
    if (!run) throw new NotFoundException('Run not found.');
    const role = await this.auth.assertOrgRole(actor, run.organization_id, [
      'owner',
      'developer',
      'security_reviewer',
      'release_manager',
    ]);

    if (['COMPLETED', 'PARTIAL', 'FAILED', 'REJECTED', 'CANCELLED'].includes(run.status)) {
      return this.getRun(actor, runId);
    }

    await this.db.query(
      "UPDATE runs SET status = 'CANCELLED', cancelled_at = NOW(), completed_at = NOW(), rejection_reason = 'Cancelled by authorized user.' WHERE id = $1",
      [runId],
    );

    const proc = this.activeProcesses.get(runId);
    if (proc) {
      proc.kill('SIGTERM');
      this.activeProcesses.delete(runId);
    }

    await this.billing.releaseStaticScanUsage(run.organization_id, run.idempotency_key);
    await this.appendRunEvent(
      run.organization_id,
      runId,
      'run.cancelled',
      'CANCELLED',
      'Run cancelled; reserved quota units released idempotently.',
    );

    await this.audit.record({
      organizationId: run.organization_id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'run.cancelled',
      resourceType: 'run',
      resourceId: runId,
    });

    return this.getRun(actor, runId);
  }

  async getRun(actor: AuthUser, runId: string) {
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      release_id: string;
      scope_id: string;
      status: RunState;
      modules_json: string[];
      disabled_rules_json: string[];
      scanner_name: string | null;
      scanner_version: string | null;
      ruleset_version: string | null;
      ruleset_digest_sha256: string | null;
      metadata_json: Record<string, unknown> | null;
      limitations_json: string[];
      rejection_reason: string | null;
      started_at: Date | string | null;
      completed_at: Date | string | null;
      cancelled_at: Date | string | null;
      created_at: Date | string;
    }>('SELECT * FROM runs WHERE id = $1', [runId]);
    const r = res.rows[0];
    if (!r) throw new NotFoundException('Run not found.');
    await this.auth.assertOrgRole(actor, r.organization_id);

    const eventsRes = await this.db.query<{
      id: string;
      seq: string;
      event_type: string;
      message: string;
      state: RunState;
      created_at: Date | string;
    }>('SELECT * FROM run_events WHERE run_id = $1 ORDER BY seq ASC', [runId]);

    return {
      id: r.id,
      organizationId: r.organization_id,
      projectId: r.project_id,
      releaseId: r.release_id,
      scopeId: r.scope_id,
      status: r.status,
      modules: r.modules_json,
      disabledRules: r.disabled_rules_json,
      scannerName: r.scanner_name,
      scannerVersion: r.scanner_version,
      rulesetVersion: r.ruleset_version,
      rulesetDigestSha256: r.ruleset_digest_sha256,
      metadata: r.metadata_json,
      limitations: r.limitations_json,
      rejectionReason: r.rejection_reason,
      startedAt: r.started_at ? new Date(r.started_at).toISOString() : null,
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
      cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
      events: eventsRes.rows.map((e) => ({
        id: e.id,
        seq: Number(e.seq),
        eventType: e.event_type,
        message: e.message,
        state: e.state,
        createdAt: new Date(e.created_at).toISOString(),
      })),
    };
  }

  async listProjectRuns(actor: AuthUser, projectId: string) {
    const project = await this.getProject(actor, projectId);
    const res = await this.db.query<{
      id: string;
      release_id: string;
      scope_id: string;
      status: RunState;
      scanner_version: string | null;
      ruleset_version: string | null;
      rejection_reason: string | null;
      created_at: Date | string;
      completed_at: Date | string | null;
      version_name: string;
      build_number: string;
    }>(
      `SELECT r.id, r.release_id, r.scope_id, r.status, r.scanner_version, r.ruleset_version,
              r.rejection_reason, r.created_at, r.completed_at, rel.version_name, rel.build_number
       FROM runs r
       JOIN releases rel ON rel.id = r.release_id
       WHERE r.organization_id = $1 AND r.project_id = $2
       ORDER BY r.created_at DESC LIMIT 30`,
      [project.organizationId, project.id],
    );
    return res.rows.map((r) => ({
      id: r.id,
      releaseId: r.release_id,
      scopeId: r.scope_id,
      status: r.status,
      scannerVersion: r.scanner_version,
      rulesetVersion: r.ruleset_version,
      rejectionReason: r.rejection_reason,
      versionName: r.version_name,
      buildNumber: r.build_number,
      createdAt: new Date(r.created_at).toISOString(),
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    }));
  }

  async getRunCoverage(actor: AuthUser, runId: string) {
    const run = await this.getRun(actor, runId);
    const res = await this.db.query<{
      rule_id: string;
      rule_version: string;
      status: CoverageStatus;
      reason: string | null;
    }>(
      'SELECT rule_id, rule_version, status, reason FROM coverage_records WHERE organization_id = $1 AND run_id = $2 ORDER BY rule_id ASC',
      [run.organizationId, run.id],
    );
    return res.rows.map((c) => ({
      ruleId: c.rule_id,
      ruleVersion: c.rule_version,
      status: c.status,
      reason: c.reason,
    }));
  }

  // ---- Findings ----

  async listReleaseFindings(actor: AuthUser, releaseId: string) {
    const relRes = await this.db.query<{ organization_id: string }>('SELECT organization_id FROM releases WHERE id = $1', [
      releaseId,
    ]);
    const rel = relRes.rows[0];
    if (!rel) throw new NotFoundException('Release not found.');
    await this.auth.assertOrgRole(actor, rel.organization_id);

    const latestRun = await this.db.query<{ id: string }>(
      'SELECT id FROM runs WHERE release_id = $1 AND organization_id = $2 ORDER BY created_at DESC LIMIT 1',
      [releaseId, rel.organization_id],
    );
    if (!latestRun.rows[0]) return [];

    const res = await this.db.query<{
      id: string;
      run_id: string;
      rule_id: string;
      rule_version: string;
      category: string;
      standard_control_refs_json: string[];
      severity: string;
      confidence: string;
      status: FindingStatus;
      title: string;
      summary: string;
      affected_component: string;
      source_location: string | null;
      expected_behavior: string;
      observed_behavior: string;
      evidence_redacted: string;
      remediation: string;
      impact_rationale: string;
      fingerprint: string;
      status_reason: string | null;
      created_at: Date | string;
    }>(
      `SELECT * FROM findings
       WHERE organization_id = $1 AND run_id = $2
       ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END, rule_id ASC`,
      [rel.organization_id, latestRun.rows[0].id],
    );

    return res.rows.map((f) => ({
      id: f.id,
      runId: f.run_id,
      releaseId,
      ruleId: f.rule_id,
      ruleVersion: f.rule_version,
      category: f.category,
      standardControlRefs: f.standard_control_refs_json,
      severity: f.severity,
      confidence: f.confidence,
      status: f.status,
      title: f.title,
      summary: f.summary,
      affectedComponent: f.affected_component,
      sourceLocation: f.source_location,
      expectedBehavior: f.expected_behavior,
      observedBehavior: f.observed_behavior,
      evidenceRedacted: f.evidence_redacted,
      remediation: f.remediation,
      impactRationale: f.impact_rationale,
      fingerprint: f.fingerprint,
      statusReason: f.status_reason,
      createdAt: new Date(f.created_at).toISOString(),
    }));
  }

  async getFinding(actor: AuthUser, findingId: string) {
    const res = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      release_id: string;
      run_id: string;
      rule_id: string;
      rule_version: string;
      category: string;
      standard_control_refs_json: string[];
      severity: string;
      confidence: string;
      status: FindingStatus;
      title: string;
      summary: string;
      affected_component: string;
      source_location: string | null;
      expected_behavior: string;
      observed_behavior: string;
      evidence_redacted: string;
      remediation: string;
      impact_rationale: string;
      fingerprint: string;
      status_reason: string | null;
      created_at: Date | string;
    }>('SELECT * FROM findings WHERE id = $1', [findingId]);
    const f = res.rows[0];
    if (!f) throw new NotFoundException('Finding not found.');
    await this.auth.assertOrgRole(actor, f.organization_id);
    return {
      id: f.id,
      organizationId: f.organization_id,
      projectId: f.project_id,
      releaseId: f.release_id,
      runId: f.run_id,
      ruleId: f.rule_id,
      ruleVersion: f.rule_version,
      category: f.category,
      standardControlRefs: f.standard_control_refs_json,
      severity: f.severity,
      confidence: f.confidence,
      status: f.status,
      title: f.title,
      summary: f.summary,
      affectedComponent: f.affected_component,
      sourceLocation: f.source_location,
      expectedBehavior: f.expected_behavior,
      observedBehavior: f.observed_behavior,
      evidenceRedacted: f.evidence_redacted,
      remediation: f.remediation,
      impactRationale: f.impact_rationale,
      fingerprint: f.fingerprint,
      statusReason: f.status_reason,
      createdAt: new Date(f.created_at).toISOString(),
    };
  }

  async updateFindingStatus(
    actor: AuthUser,
    findingId: string,
    input: { status: FindingStatus; reason?: string; expiresAt?: string },
  ) {
    const f = await this.getFinding(actor, findingId);
    const allowedRoles =
      input.status === 'accepted_risk' || input.status === 'false_positive'
        ? (['owner', 'security_reviewer'] as const)
        : (['owner', 'security_reviewer', 'developer', 'release_manager'] as const);
    const role = await this.auth.assertOrgRole(actor, f.organizationId, [...allowedRoles]);

    if ((input.status === 'accepted_risk' || input.status === 'false_positive') && !input.reason) {
      throw new BadRequestException('Justification reason is required when accepting risk or marking false positive.');
    }

    await this.db.query(
      `UPDATE findings
       SET status = $1, status_reason = $2, status_expires_at = $3, updated_by_user_id = $4, updated_at = NOW()
       WHERE id = $5 AND organization_id = $6`,
      [input.status, input.reason ?? null, input.expiresAt ?? null, actor.id, findingId, f.organizationId],
    );

    await this.audit.record({
      organizationId: f.organizationId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'finding.status_updated',
      resourceType: 'finding',
      resourceId: findingId,
      details: { previousStatus: f.status, newStatus: input.status, reason: input.reason ?? null },
    });

    return this.getFinding(actor, findingId);
  }

  // ---- Release Gate & Comparison ----

  private async computeGateForRelease(organizationId: string, releaseId: string) {
    const latestRunRes = await this.db.query<{ id: string; status: RunState }>(
      'SELECT id, status FROM runs WHERE organization_id = $1 AND release_id = $2 ORDER BY created_at DESC LIMIT 1',
      [organizationId, releaseId],
    );
    const latestRun = latestRunRes.rows[0];
    const { ruleset } = loadVerifiedRuleset();
    const requiredRuleIds = ruleset.rules.filter((r) => r.requiredForReleaseGate).map((r) => r.ruleId);

    if (!latestRun) {
      return evaluateReleaseGate({
        runStatus: 'CREATED',
        findings: [],
        coverage: [],
        requiredRuleIds,
      });
    }

    const findingsRes = await this.db.query<{
      id: string;
      rule_id: string;
      rule_version: string;
      severity: PolicyFindingInput['severity'];
      confidence: PolicyFindingInput['confidence'];
      status: FindingStatus;
      title: string;
      fingerprint: string;
      affected_component: string;
    }>('SELECT id, rule_id, rule_version, severity, confidence, status, title, fingerprint, affected_component FROM findings WHERE organization_id = $1 AND run_id = $2', [
      organizationId,
      latestRun.id,
    ]);

    const covRes = await this.db.query<{
      rule_id: string;
      rule_version: string;
      status: CoverageStatus;
      reason: string | null;
    }>('SELECT rule_id, rule_version, status, reason FROM coverage_records WHERE organization_id = $1 AND run_id = $2', [
      organizationId,
      latestRun.id,
    ]);

    const ovRes = await this.db.query<{
      decision: 'PASS_WITHIN_TESTED_SCOPE' | 'REVIEW';
      reason: string;
      approved_by_email: string;
      created_at: Date | string;
      expires_at: Date | string;
    }>(
      'SELECT decision, reason, approved_by_email, created_at, expires_at FROM gate_overrides WHERE organization_id = $1 AND release_id = $2 ORDER BY created_at DESC LIMIT 1',
      [organizationId, releaseId],
    );

    const ov = ovRes.rows[0];
    return evaluateReleaseGate({
      runStatus: latestRun.status,
      findings: findingsRes.rows.map((f) => ({
        id: f.id,
        ruleId: f.rule_id,
        ruleVersion: f.rule_version,
        severity: f.severity,
        confidence: f.confidence,
        status: f.status,
        title: f.title,
        fingerprint: f.fingerprint,
        affectedComponent: f.affected_component,
      })),
      coverage: covRes.rows.map((c) => ({
        ruleId: c.rule_id,
        ruleVersion: c.rule_version,
        status: c.status,
        reason: c.reason,
      })),
      requiredRuleIds,
      override: ov
        ? {
            decision: ov.decision,
            reason: ov.reason,
            approvedByEmail: ov.approved_by_email,
            approvedAt: new Date(ov.created_at).toISOString(),
            expiresAt: new Date(ov.expires_at).toISOString(),
          }
        : null,
    });
  }

  async getReleaseGate(actor: AuthUser, releaseId: string) {
    const relRes = await this.db.query<{ organization_id: string; project_id: string; version_name: string }>(
      'SELECT organization_id, project_id, version_name FROM releases WHERE id = $1',
      [releaseId],
    );
    const rel = relRes.rows[0];
    if (!rel) throw new NotFoundException('Release not found.');
    await this.auth.assertOrgRole(actor, rel.organization_id);
    const gate = await this.computeGateForRelease(rel.organization_id, releaseId);
    return { releaseId, versionName: rel.version_name, ...gate };
  }

  async overrideReleaseGate(
    actor: AuthUser,
    releaseId: string,
    input: { decision: 'PASS_WITHIN_TESTED_SCOPE' | 'REVIEW'; reason: string; expiresAt: string },
  ) {
    const relRes = await this.db.query<{ organization_id: string }>('SELECT organization_id FROM releases WHERE id = $1', [
      releaseId,
    ]);
    const rel = relRes.rows[0];
    if (!rel) throw new NotFoundException('Release not found.');
    const role = await this.auth.assertOrgRole(actor, rel.organization_id, [
      'owner',
      'release_manager',
      'security_reviewer',
    ]);

    const exp = new Date(input.expiresAt);
    if (Number.isNaN(exp.getTime()) || exp <= new Date()) {
      throw new BadRequestException('Override expiry must be in the future.');
    }

    const overrideId = newUuid();
    await this.db.query(
      `INSERT INTO gate_overrides (id, organization_id, release_id, decision, reason, approved_by_user_id, approved_by_email, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [overrideId, rel.organization_id, releaseId, input.decision, input.reason.trim(), actor.id, actor.email, exp.toISOString()],
    );

    await this.audit.record({
      organizationId: rel.organization_id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'gate.override_applied',
      resourceType: 'release',
      resourceId: releaseId,
      details: { decision: input.decision, reason: input.reason.trim(), expiresAt: exp.toISOString() },
    });

    return this.getReleaseGate(actor, releaseId);
  }

  async compareProjectReleases(
    actor: AuthUser,
    projectId: string,
    baseReleaseId: string,
    candidateReleaseId: string,
  ) {
    const project = await this.getProject(actor, projectId);
    const loadReleaseData = async (relId: string) => {
      const relRes = await this.db.query<{ id: string; version_name: string; build_number: string; artifact_sha256: string }>(
        'SELECT id, version_name, build_number, artifact_sha256 FROM releases WHERE id = $1 AND organization_id = $2 AND project_id = $3',
        [relId, project.organizationId, project.id],
      );
      if (!relRes.rows[0]) throw new NotFoundException(`Release ${relId} not found in project.`);
      const runRes = await this.db.query<{ id: string; status: RunState; ruleset_version: string | null }>(
        'SELECT id, status, ruleset_version FROM runs WHERE release_id = $1 AND organization_id = $2 ORDER BY created_at DESC LIMIT 1',
        [relId, project.organizationId],
      );
      const run = runRes.rows[0];
      if (!run) {
        return {
          release: relRes.rows[0],
          run: null,
          findings: [] as PolicyFindingInput[],
          coverage: [] as PolicyCoverageInput[],
        };
      }
      const fRes = await this.db.query<{
        id: string;
        rule_id: string;
        rule_version: string;
        severity: PolicyFindingInput['severity'];
        confidence: PolicyFindingInput['confidence'];
        status: FindingStatus;
        title: string;
        fingerprint: string;
        affected_component: string;
      }>('SELECT id, rule_id, rule_version, severity, confidence, status, title, fingerprint, affected_component FROM findings WHERE organization_id = $1 AND run_id = $2', [
        project.organizationId,
        run.id,
      ]);
      const cRes = await this.db.query<{
        rule_id: string;
        rule_version: string;
        status: CoverageStatus;
        reason: string | null;
      }>('SELECT rule_id, rule_version, status, reason FROM coverage_records WHERE organization_id = $1 AND run_id = $2', [
        project.organizationId,
        run.id,
      ]);
      return {
        release: relRes.rows[0],
        run,
        findings: fRes.rows.map((f) => ({
          id: f.id,
          ruleId: f.rule_id,
          ruleVersion: f.rule_version,
          severity: f.severity,
          confidence: f.confidence,
          status: f.status,
          title: f.title,
          fingerprint: f.fingerprint,
          affectedComponent: f.affected_component,
        })),
        coverage: cRes.rows.map((c) => ({
          ruleId: c.rule_id,
          ruleVersion: c.rule_version,
          status: c.status,
          reason: c.reason,
        })),
      };
    };

    const base = await loadReleaseData(baseReleaseId);
    const candidate = await loadReleaseData(candidateReleaseId);
    const diff = compareReleases({
      baseFindings: base.findings,
      baseCoverage: base.coverage,
      candidateFindings: candidate.findings,
      candidateCoverage: candidate.coverage,
    });
    const candidateGate = await this.computeGateForRelease(project.organizationId, candidateReleaseId);

    return {
      projectId: project.id,
      baseRelease: {
        id: base.release.id,
        versionName: base.release.version_name,
        buildNumber: base.release.build_number,
        artifactSha256: base.release.artifact_sha256,
        runId: base.run?.id ?? null,
        runStatus: base.run?.status ?? null,
      },
      candidateRelease: {
        id: candidate.release.id,
        versionName: candidate.release.version_name,
        buildNumber: candidate.release.build_number,
        artifactSha256: candidate.release.artifact_sha256,
        runId: candidate.run?.id ?? null,
        runStatus: candidate.run?.status ?? null,
      },
      candidateGate,
      ...diff,
    };
  }

  async generateReleaseReport(actor: AuthUser, releaseId: string, format: 'json' | 'html') {
    const relRes = await this.db.query<{
      id: string;
      organization_id: string;
      project_id: string;
      version_name: string;
      build_number: string;
      artifact_sha256: string;
      environment: string;
      org_name: string;
      project_name: string;
      package_identifier: string;
    }>(
      `SELECT r.*, o.name AS org_name, p.name AS project_name, p.package_identifier
       FROM releases r
       JOIN organizations o ON o.id = r.organization_id
       JOIN projects p ON p.id = r.project_id
       WHERE r.id = $1`,
      [releaseId],
    );
    const rel = relRes.rows[0];
    if (!rel) throw new NotFoundException('Release not found.');
    const role = await this.auth.assertOrgRole(actor, rel.organization_id);

    const entitlement = await this.billing.getActiveEntitlement(rel.organization_id);
    if (format === 'html' && !entitlement.features.reportExportHtml) {
      throw new ForbiddenException('HTML report export is not included in the active plan.');
    }

    const latestRunRes = await this.db.query<{
      id: string;
      scope_id: string;
      status: RunState;
      scanner_name: string | null;
      scanner_version: string | null;
      ruleset_version: string | null;
      ruleset_digest_sha256: string | null;
      limitations_json: string[];
      started_at: Date | string | null;
      completed_at: Date | string | null;
      created_at: Date | string;
    }>('SELECT * FROM runs WHERE release_id = $1 AND organization_id = $2 ORDER BY created_at DESC LIMIT 1', [
      releaseId,
      rel.organization_id,
    ]);
    const run = latestRunRes.rows[0];
    if (!run) throw new BadRequestException('No scan run exists yet for this release.');

    const scopeRes = await this.db.query<{
      id: string;
      environment: string;
      owner_attestation: string;
      expires_at: Date | string;
    }>('SELECT id, environment, owner_attestation, expires_at FROM scopes WHERE id = $1', [run.scope_id]);
    const scope = scopeRes.rows[0];

    const findings = await this.listReleaseFindings(actor, releaseId);
    const coverage = await this.getRunCoverage(actor, run.id);
    const gate = await this.computeGateForRelease(rel.organization_id, releaseId);

    const payload = {
      generatedAt: new Date().toISOString(),
      organizationName: rel.org_name,
      projectName: rel.project_name,
      packageIdentifier: rel.package_identifier,
      releaseId: rel.id,
      versionName: rel.version_name,
      buildNumber: rel.build_number,
      artifactSha256: rel.artifact_sha256,
      environment: rel.environment,
      scopeSummary: {
        scopeId: scope?.id ?? run.scope_id,
        environment: scope?.environment ?? rel.environment,
        ownerAttestation: scope?.owner_attestation ?? 'Verified project owner scope',
        expiresAt: scope ? new Date(scope.expires_at).toISOString() : new Date().toISOString(),
      },
      runSummary: {
        runId: run.id,
        status: run.status,
        scannerName: run.scanner_name ?? 'appsentinel-android-static',
        scannerVersion: run.scanner_version ?? '1.0.0',
        rulesetVersion: run.ruleset_version ?? '1.0.0',
        rulesetDigestSha256: run.ruleset_digest_sha256 ?? 'unavailable',
        startedAt: run.started_at ? new Date(run.started_at).toISOString() : new Date(run.created_at).toISOString(),
        completedAt: run.completed_at ? new Date(run.completed_at).toISOString() : null,
      },
      gate,
      findings,
      coverage,
      limitations: run.limitations_json ?? [],
    };

    await this.audit.record({
      organizationId: rel.organization_id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'report.exported',
      resourceType: 'release',
      resourceId: releaseId,
      details: { format, runId: run.id, gateDecision: gate.effectiveDecision },
    });

    if (format === 'html') {
      return { contentType: 'text/html; charset=utf-8', body: buildRedactedHtmlReport(payload) };
    }
    return { contentType: 'application/json; charset=utf-8', body: buildRedactedJsonReport(payload) };
  }
}
