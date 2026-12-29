import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { OrgRole, StaffRole } from '@appsentinel/contracts';
import { DatabaseService, type DbExecutor } from '../db/database.service.js';
import {
  generateSessionToken,
  generateTotpSecret,
  hashPassword,
  hashToken,
  newUuid,
  verifyPassword,
  verifyTotpCode,
} from '../common/crypto.js';
import { AuditService } from '../audit/audit.service.js';
import { INITIAL_PLANS } from '../billing/seed-catalog.js';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  staffRole: StaffRole | null;
  mfaEnabled: boolean;
  mfaVerified: boolean;
  sessionId: string;
}

export interface OrgMembershipView {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: OrgRole;
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'org'}-${Math.random().toString(36).slice(2, 7)}`;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async signup(input: {
    email: string;
    password: string;
    fullName: string;
    organizationName: string;
  }): Promise<{
    user: AuthUser;
    organization: { id: string; name: string; slug: string };
    sessionToken: string;
  }> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      throw new ConflictException('An account with this email already exists.');
    }

    const userId = newUuid();
    const orgId = newUuid();
    const membershipId = newUuid();
    const slug = slugify(input.organizationName);
    const passwordHash = hashPassword(input.password);
    const { rawToken, tokenHash } = generateSessionToken();
    const sessionId = newUuid();
    const sessionExpiry = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();

    const freePlan = INITIAL_PLANS.find((p) => p.tier === 'free')!;
    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60_000);
    const subscriptionId = newUuid();

    await this.db.withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, email, password_hash, full_name, staff_role, mfa_enabled)
         VALUES ($1,$2,$3,$4,NULL,FALSE)`,
        [userId, email, passwordHash, input.fullName.trim()],
      );

      await tx.query(
        `INSERT INTO organizations (id, name, slug, status)
         VALUES ($1,$2,$3,'active')`,
        [orgId, input.organizationName.trim(), slug],
      );

      await tx.query(
        `INSERT INTO memberships (id, organization_id, user_id, role)
         VALUES ($1,$2,$3,'owner')`,
        [membershipId, orgId, userId],
      );

      await tx.query(
        `INSERT INTO billing_accounts (id, organization_id, provider, provider_customer_ref, billing_email, billing_status)
         VALUES ($1,$2,'sandbox_fake',$3,$4,'active')`,
        [newUuid(), orgId, `cus_sandbox_${orgId.replace(/-/g, '').slice(0, 16)}`, email],
      );

      await tx.query(
        `INSERT INTO subscriptions (
          id, organization_id, plan_version_id, price_version_id, provider,
          provider_subscription_ref, state, current_period_start, current_period_end, cancel_at_period_end
        ) VALUES ($1,$2,$3,$4,'sandbox_fake',NULL,'FREE',$5,$6,FALSE)`,
        [
          subscriptionId,
          orgId,
          freePlan.planVersionId,
          freePlan.prices[0].id,
          now.toISOString(),
          periodEnd.toISOString(),
        ],
      );

      await tx.query(
        `INSERT INTO entitlement_snapshots (
          id, organization_id, subscription_id, plan_version_id, state, features_json, quotas_json, effective_from
        ) VALUES ($1,$2,$3,$4,'FREE',$5::jsonb,$6::jsonb,$7)`,
        [
          newUuid(),
          orgId,
          subscriptionId,
          freePlan.planVersionId,
          JSON.stringify(freePlan.features),
          JSON.stringify(freePlan.quotas),
          now.toISOString(),
        ],
      );

      await tx.query(
        `INSERT INTO spending_policies (
          id, organization_id, hard_cap_enabled, allow_paid_overage, overage_cap_minor,
          currency, soft_alert_thresholds_json, updated_by_user_id
        ) VALUES ($1,$2,TRUE,FALSE,0,'INR','[70,90,100]'::jsonb,$3)`,
        [newUuid(), orgId, userId],
      );

      await tx.query(
        `INSERT INTO sessions (id, user_id, token_hash, mfa_verified, expires_at)
         VALUES ($1,$2,$3,FALSE,$4)`,
        [sessionId, userId, tokenHash, sessionExpiry],
      );

      await this.audit.record(
        {
          organizationId: orgId,
          actorUserId: userId,
          actorEmail: email,
          actorRole: 'owner',
          action: 'auth.signup',
          resourceType: 'organization',
          resourceId: orgId,
          details: { organizationName: input.organizationName.trim(), initialPlan: 'free' },
        },
        tx,
      );
    });

    return {
      user: {
        id: userId,
        email,
        fullName: input.fullName.trim(),
        staffRole: null,
        mfaEnabled: false,
        mfaVerified: false,
        sessionId,
      },
      organization: { id: orgId, name: input.organizationName.trim(), slug },
      sessionToken: rawToken,
    };
  }

  async login(input: { email: string; password: string; totpCode?: string }): Promise<{
    user: AuthUser;
    memberships: OrgMembershipView[];
    sessionToken: string;
    mfaRequired?: boolean;
  }> {
    const email = input.email.trim().toLowerCase();
    const res = await this.db.query<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      staff_role: StaffRole | null;
      mfa_secret: string | null;
      mfa_enabled: boolean;
    }>('SELECT id, email, password_hash, full_name, staff_role, mfa_secret, mfa_enabled FROM users WHERE email = $1', [
      email,
    ]);

    const row = res.rows[0];
    if (!row || !verifyPassword(input.password, row.password_hash)) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    let mfaVerified = false;
    if (row.mfa_enabled) {
      if (!input.totpCode) {
        throw new UnauthorizedException({
          code: 'MFA_REQUIRED',
          message: 'Multi-factor authentication code is required for this account.',
        });
      }
      if (!row.mfa_secret || !verifyTotpCode(row.mfa_secret, input.totpCode)) {
        throw new UnauthorizedException('Invalid MFA verification code.');
      }
      mfaVerified = true;
    }

    const { rawToken, tokenHash } = generateSessionToken();
    const sessionId = newUuid();
    const sessionDurationMs = row.staff_role ? 4 * 60 * 60_000 : 7 * 24 * 60 * 60_000;
    const expiresAt = new Date(Date.now() + sessionDurationMs).toISOString();

    await this.db.query(
      `INSERT INTO sessions (id, user_id, token_hash, mfa_verified, expires_at)
       VALUES ($1,$2,$3,$4,$5)`,
      [sessionId, row.id, tokenHash, mfaVerified, expiresAt],
    );

    const memberships = await this.getUserMemberships(row.id);

    await this.audit.record({
      organizationId: memberships[0]?.organizationId ?? null,
      actorUserId: row.id,
      actorEmail: row.email,
      actorRole: row.staff_role ?? memberships[0]?.role ?? 'user',
      action: 'auth.login',
      resourceType: 'session',
      resourceId: sessionId,
      details: { mfaVerified, isStaff: Boolean(row.staff_role) },
    });

    return {
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        staffRole: row.staff_role,
        mfaEnabled: row.mfa_enabled,
        mfaVerified,
        sessionId,
      },
      memberships,
      sessionToken: rawToken,
    };
  }

  async logout(sessionId: string): Promise<void> {
    await this.db.query('UPDATE sessions SET revoked_at = NOW() WHERE id = $1', [sessionId]);
  }

  async resolveSession(rawToken: string | undefined): Promise<AuthUser | null> {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const res = await this.db.query<{
      session_id: string;
      mfa_verified: boolean;
      user_id: string;
      email: string;
      full_name: string;
      staff_role: StaffRole | null;
      mfa_enabled: boolean;
    }>(
      `SELECT s.id AS session_id, s.mfa_verified, u.id AS user_id, u.email, u.full_name, u.staff_role, u.mfa_enabled
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.user_id,
      email: row.email,
      fullName: row.full_name,
      staffRole: row.staff_role,
      mfaEnabled: row.mfa_enabled,
      mfaVerified: row.mfa_verified,
      sessionId: row.session_id,
    };
  }

  async getUserMemberships(userId: string): Promise<OrgMembershipView[]> {
    const res = await this.db.query<{
      organization_id: string;
      name: string;
      slug: string;
      role: OrgRole;
    }>(
      `SELECT m.organization_id, o.name, o.slug, m.role
       FROM memberships m
       JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = $1
       ORDER BY o.created_at ASC`,
      [userId],
    );
    return res.rows.map((r) => ({
      organizationId: r.organization_id,
      organizationName: r.name,
      organizationSlug: r.slug,
      role: r.role,
    }));
  }

  async assertOrgRole(
    user: AuthUser,
    organizationId: string,
    allowedRoles?: OrgRole[],
    executor?: DbExecutor,
  ): Promise<OrgRole> {
    const db = executor ?? this.db;
    const res = await db.query<{ role: OrgRole }>(
      'SELECT role FROM memberships WHERE organization_id = $1 AND user_id = $2',
      [organizationId, user.id],
    );
    const row = res.rows[0];
    if (!row) {
      throw new ForbiddenException({
        dimension: 'identity_role',
        code: 'TENANT_ACCESS_DENIED',
        message: 'You do not have membership in this organization.',
        recommendedAction: 'Switch to an authorized workspace or request membership from an organization owner.',
      });
    }
    if (allowedRoles && !allowedRoles.includes(row.role)) {
      throw new ForbiddenException({
        dimension: 'identity_role',
        code: 'INSUFFICIENT_ORG_ROLE',
        message: `Role '${row.role}' is not permitted for this action. Required: ${allowedRoles.join(', ')}.`,
        recommendedAction: 'Request approval from an organization owner or authorized role.',
      });
    }
    return row.role;
  }

  assertStaffRole(user: AuthUser, allowedRoles: StaffRole[]): StaffRole {
    if (!user.staffRole || !allowedRoles.includes(user.staffRole)) {
      throw new ForbiddenException({
        dimension: 'identity_role',
        code: 'STAFF_ROLE_REQUIRED',
        message: 'Internal operator privileges are required for this endpoint.',
        recommendedAction: 'Sign in with an authorized internal operator account.',
      });
    }
    if (!user.mfaEnabled || !user.mfaVerified) {
      throw new ForbiddenException({
        dimension: 'identity_role',
        code: 'STAFF_MFA_REQUIRED',
        message: 'Verified MFA session is mandatory for internal operator console actions.',
        recommendedAction: 'Enroll and verify TOTP MFA before accessing operator controls.',
      });
    }
    return user.staffRole;
  }

  async enrollMfa(user: AuthUser): Promise<{ secret: string; otpauthUri: string }> {
    const secret = generateTotpSecret();
    await this.db.query('UPDATE users SET mfa_secret = $1 WHERE id = $2', [secret, user.id]);
    const label = encodeURIComponent(`AppSentinelAI:${user.email}`);
    const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=AppSentinelAI`;
    return { secret, otpauthUri };
  }

  async verifyAndEnableMfa(user: AuthUser, code: string): Promise<{ mfaEnabled: true; mfaVerified: true }> {
    const res = await this.db.query<{ mfa_secret: string | null }>(
      'SELECT mfa_secret FROM users WHERE id = $1',
      [user.id],
    );
    const secret = res.rows[0]?.mfa_secret;
    if (!secret) {
      throw new BadRequestException('MFA enrollment has not been initiated for this account.');
    }
    if (!verifyTotpCode(secret, code)) {
      throw new BadRequestException('Invalid 6-digit MFA code.');
    }
    await this.db.withTransaction(async (tx) => {
      await tx.query('UPDATE users SET mfa_enabled = TRUE WHERE id = $1', [user.id]);
      await tx.query('UPDATE sessions SET mfa_verified = TRUE WHERE id = $1', [user.sessionId]);
      await this.audit.record(
        {
          actorUserId: user.id,
          actorEmail: user.email,
          actorRole: user.staffRole ?? 'user',
          action: 'auth.mfa_enabled',
          resourceType: 'user',
          resourceId: user.id,
        },
        tx,
      );
    });
    return { mfaEnabled: true, mfaVerified: true };
  }

  async addOrgMember(
    actor: AuthUser,
    organizationId: string,
    input: { email: string; fullName: string; password: string; role: OrgRole },
  ): Promise<{ userId: string; email: string; role: OrgRole }> {
    await this.assertOrgRole(actor, organizationId, ['owner']);
    const email = input.email.trim().toLowerCase();

    let userId: string;
    const existing = await this.db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows[0]) {
      userId = existing.rows[0].id;
    } else {
      userId = newUuid();
      await this.db.query(
        `INSERT INTO users (id, email, password_hash, full_name, staff_role, mfa_enabled)
         VALUES ($1,$2,$3,$4,NULL,FALSE)`,
        [userId, email, hashPassword(input.password), input.fullName.trim()],
      );
    }

    await this.db.query(
      `INSERT INTO memberships (id, organization_id, user_id, role)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [newUuid(), organizationId, userId, input.role],
    );

    await this.audit.record({
      organizationId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: 'owner',
      action: 'org.member_added',
      resourceType: 'membership',
      resourceId: userId,
      details: { targetEmail: email, assignedRole: input.role },
    });

    return { userId, email, role: input.role };
  }

  async createInternalStaffAccount(input: {
    email: string;
    password: string;
    fullName: string;
    staffRole: StaffRole;
    mfaSecret?: string;
  }): Promise<{ userId: string; mfaSecret: string }> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.db.query<{ id: string; mfa_secret: string | null }>(
      'SELECT id, mfa_secret FROM users WHERE email = $1',
      [email],
    );
    if (existing.rows[0]) {
      return { userId: existing.rows[0].id, mfaSecret: existing.rows[0].mfa_secret ?? '' };
    }
    const userId = newUuid();
    const mfaSecret = input.mfaSecret ?? generateTotpSecret();
    await this.db.query(
      `INSERT INTO users (id, email, password_hash, full_name, staff_role, mfa_secret, mfa_enabled)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE)`,
      [userId, email, hashPassword(input.password), input.fullName, input.staffRole, mfaSecret],
    );
    return { userId, mfaSecret };
  }
}
