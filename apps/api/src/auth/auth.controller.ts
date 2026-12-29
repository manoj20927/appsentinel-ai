import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { LoginSchema, OrgRoleSchema, SignupSchema } from '@appsentinel/contracts';
import { loadVerifiedRuleset } from '@appsentinel/rules';
import { AuthService } from './auth.service.js';
import { SESSION_COOKIE_NAME, SessionAuthGuard, type AuthenticatedRequest } from './auth.guard.js';
import { parseOrThrow } from '../common/zod-pipe.js';
import { DatabaseService } from '../db/database.service.js';
import { BillingService } from '../billing/billing.service.js';
import { ScansService } from '../scans/scans.service.js';
import { generateTotpCode } from '../common/crypto.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function findFixturesDir(): string {
  let cur = resolve(__dirname);
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(cur, 'packages', 'test-fixtures', 'generated');
    if (existsSync(candidate)) return candidate;
    cur = dirname(cur);
  }
  return resolve('packages/test-fixtures/generated');
}

const AddMemberSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2).max(120),
  password: z.string().min(10).max(128),
  role: OrgRoleSchema,
});

const VerifyMfaSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
});

function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

@Controller('v1')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly scans: ScansService,
  ) {}

  @Get('health')
  async health() {
    await this.db.query('SELECT 1 AS ok');
    const { manifest } = loadVerifiedRuleset();
    return {
      status: 'ok',
      service: 'appsentinel-api',
      driver: this.db.driverKind,
      billingMode: process.env.BILLING_MODE ?? 'sandbox',
      rulesetVersion: manifest.rulesetVersion,
      rulesetDigestSha256: manifest.canonicalDigestSha256,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('auth/signup')
  async signup(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const parsed = parseOrThrow(SignupSchema, body);
    const out = await this.auth.signup(parsed);
    setSessionCookie(res, out.sessionToken);
    return {
      user: out.user,
      organization: out.organization,
      accessToken: out.sessionToken,
    };
  }

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const parsed = parseOrThrow(LoginSchema, body);
    const out = await this.auth.login(parsed);
    setSessionCookie(res, out.sessionToken);
    return {
      user: out.user,
      memberships: out.memberships,
      accessToken: out.sessionToken,
    };
  }

  @Post('auth/logout')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async logout(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.user!.sessionId);
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { loggedOut: true };
  }

  @Get('auth/me')
  @UseGuards(SessionAuthGuard)
  async me(@Req() req: AuthenticatedRequest) {
    const memberships = await this.auth.getUserMemberships(req.user!.id);
    return {
      user: req.user,
      memberships,
    };
  }

  @Post('auth/mfa/enroll')
  @UseGuards(SessionAuthGuard)
  async enrollMfa(@Req() req: AuthenticatedRequest) {
    return this.auth.enrollMfa(req.user!);
  }

  @Post('auth/mfa/verify')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async verifyMfa(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const { code } = parseOrThrow(VerifyMfaSchema, body);
    return this.auth.verifyAndEnableMfa(req.user!, code);
  }

  @Get('organizations/:id/members')
  @UseGuards(SessionAuthGuard)
  async listMembers(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    await this.auth.assertOrgRole(req.user!, organizationId);
    const res = await this.db.query<{
      user_id: string;
      email: string;
      full_name: string;
      role: string;
      created_at: Date | string;
    }>(
      `SELECT m.user_id, u.email, u.full_name, m.role, m.created_at
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.organization_id = $1 ORDER BY m.created_at ASC`,
      [organizationId],
    );
    return res.rows.map((r) => ({
      userId: r.user_id,
      email: r.email,
      fullName: r.full_name,
      role: r.role,
      joinedAt: new Date(r.created_at).toISOString(),
    }));
  }

  @Post('organizations/:id/members')
  @UseGuards(SessionAuthGuard)
  async addMember(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(AddMemberSchema, body);
    return this.auth.addOrgMember(req.user!, organizationId, parsed);
  }

  @Get('organizations/:id/audit')
  @UseGuards(SessionAuthGuard)
  async listOrgAudit(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    await this.auth.assertOrgRole(req.user!, organizationId, ['owner', 'security_reviewer', 'billing_admin']);
    const res = await this.db.query(
      'SELECT * FROM audit_events WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 80',
      [organizationId],
    );
    return res.rows.map((e: Record<string, unknown>) => ({
      id: e.id,
      actorEmail: e.actor_email,
      actorRole: e.actor_role,
      action: e.action,
      resourceType: e.resource_type,
      resourceId: e.resource_id,
      correlationId: e.correlation_id,
      details: e.details_json,
      createdAt: new Date(String(e.created_at)).toISOString(),
    }));
  }

  /**
   * Local development helper ONLY: seeds a clearly labeled Synthetic Pilot Demo Workspace
   * using real synthetic APK fixtures executed through the real Python static worker and
   * real signed sandbox billing webhooks. Disabled in production.
   */
  @Post('dev/seed-pilot')
  @HttpCode(200)
  async seedSyntheticPilot(@Res({ passthrough: true }) res: Response) {
    if (process.env.NODE_ENV === 'production') {
      throw new ForbiddenException('Synthetic demo seeding is disabled in production.');
    }

    const demoEmail = 'pilot-owner@synthetic-agency.test';
    const demoPass = 'PilotDemo!2026';
    const staffEmail = 'operator@appsentinel-internal.test';
    const staffPass = 'OperatorMfa!2026';

    const staff = await this.auth.createInternalStaffAccount({
      email: staffEmail,
      password: staffPass,
      fullName: 'AppSentinel Platform Operator',
      staffRole: 'platform_admin',
    });

    const existingUser = await this.db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [demoEmail]);
    if (existingUser.rows[0]) {
      const loginOut = await this.auth.login({ email: demoEmail, password: demoPass });
      setSessionCookie(res, loginOut.sessionToken);
      const orgId = loginOut.memberships[0].organizationId;
      const projects = await this.scans.listProjects(loginOut.user, orgId);
      return {
        alreadySeeded: true,
        isSyntheticDemoWorkspace: true,
        organizationId: orgId,
        projectId: projects[0]?.id ?? null,
        customerLogin: { email: demoEmail, password: demoPass },
        operatorLogin: {
          email: staffEmail,
          password: staffPass,
          currentTotpCode: staff.mfaSecret ? generateTotpCode(staff.mfaSecret) : null,
        },
      };
    }

    const signedUp = await this.auth.signup({
      email: demoEmail,
      password: demoPass,
      fullName: 'Aarav Mehta (Synthetic Agency Owner)',
      organizationName: 'Synthetic Demo — Apex Mobile Agency',
    });
    setSessionCookie(res, signedUp.sessionToken);

    const orgId = signedUp.organization.id;
    const actor = signedUp.user;

    // Upgrade pilot org via real signed sandbox checkout + webhook to Developer plan
    const chk = await this.billing.createCheckoutSession(actor, orgId, {
      priceVersionId: 'price_dev_inr_mo_v1',
      provider: 'sandbox_fake',
    });
    await this.billing.completeSandboxCheckout(actor, orgId, chk.providerSessionRef, 'paid');

    // Create authorized FieldWork Flutter project + staging scope
    const project = await this.scans.createProject(actor, orgId, {
      name: 'FieldWork Ops (Synthetic Pilot)',
      platform: 'android',
      framework: 'flutter',
      packageIdentifier: 'com.acme.fieldwork.pilot',
      defaultEnvironment: 'staging',
    });

    const scope = await this.scans.createScope(actor, project.id, {
      environment: 'staging',
      packageIdentifier: 'com.acme.fieldwork.pilot',
      allowedDomains: ['staging.fieldwork.example.test'],
      allowPrivateStaticAudit: true,
      ownerAttestation: 'Synthetic owned FieldWork pilot build authorized for static release audit testing.',
      expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60_000).toISOString(),
    });

    const fixturesDir = findFixturesDir();
    const runFixture = async (fileName: string, versionName: string, buildNumber: string, notes: string) => {
      const full = join(fixturesDir, fileName);
      if (!existsSync(full)) {
        throw new BadRequestException(`Synthetic fixture missing: ${full}. Run npm run fixtures:generate first.`);
      }
      const bytes = readFileSync(full);
      const sess = await this.scans.createUploadSession(actor, project.id, {
        fileName,
        contentType: 'application/vnd.android.package-archive',
        expectedSizeBytes: bytes.length,
      });
      await this.scans.uploadArtifactContent(actor, sess.artifactId, bytes);
      await this.scans.completeArtifactUpload(actor, sess.artifactId);
      const rel = await this.scans.createRelease(actor, project.id, {
        artifactId: sess.artifactId,
        versionName,
        buildNumber,
        environment: 'staging',
        notes,
      });
      const run = await this.scans.createRun(actor, rel.id, {
        scopeId: scope.id,
        modules: ['android_static_audit'],
      });
      // Wait up to 8s for deterministic static worker to complete
      for (let i = 0; i < 40; i += 1) {
        const cur = await this.scans.getRun(actor, run.id);
        if (['COMPLETED', 'PARTIAL', 'FAILED', 'REJECTED', 'CANCELLED'].includes(cur.status)) {
          return { releaseId: rel.id, runId: run.id, status: cur.status };
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      return { releaseId: rel.id, runId: run.id, status: 'RUNNING' };
    };

    const base = await runFixture(
      'fieldwork-v1.0.0-seeded.apk',
      '1.0.0',
      '101',
      'Synthetic baseline build with deliberate non-real seeded risks.',
    );
    const candidate = await runFixture(
      'fieldwork-v1.1.0-patched.apk',
      '1.1.0',
      '102',
      'Synthetic candidate build resolving debuggable, cleartext, synthetic secret, and dependency risks while retaining allowBackup.',
    );

    return {
      alreadySeeded: false,
      isSyntheticDemoWorkspace: true,
      organizationId: orgId,
      projectId: project.id,
      baseRelease: base,
      candidateRelease: candidate,
      customerLogin: { email: demoEmail, password: demoPass },
      operatorLogin: {
        email: staffEmail,
        password: staffPass,
        currentTotpCode: staff.mfaSecret ? generateTotpCode(staff.mfaSecret) : null,
      },
    };
  }
}
