import { Injectable, NotFoundException } from '@nestjs/common';
import { redactSensitiveText } from '@appsentinel/rules';
import { DatabaseService } from '../db/database.service.js';
import { AuthService, type AuthUser } from '../auth/auth.service.js';
import { AuditService } from '../audit/audit.service.js';
import { newCorrelationId, newUuid } from '../common/crypto.js';

@Injectable()
export class SupportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async createTicket(
    actor: AuthUser,
    organizationId: string,
    input: {
      category: string;
      subject: string;
      description: string;
      projectId?: string;
      runId?: string;
      attachSanitizedDiagnostics: boolean;
    },
  ) {
    const role = await this.auth.assertOrgRole(actor, organizationId);
    const ticketId = newUuid();
    const correlationId = newCorrelationId();

    // Only build sanitized diagnostics when explicitly consented; never attach raw APK or secrets
    let diagnosticsBundle: Record<string, unknown> | null = null;
    if (input.attachSanitizedDiagnostics) {
      diagnosticsBundle = {
        correlationId,
        organizationId,
        projectId: input.projectId ?? null,
        runId: input.runId ?? null,
        capturedAt: new Date().toISOString(),
        redactedNote: 'Sanitized metadata bundle consented by customer; excludes raw binaries and secrets.',
      };
      if (input.runId) {
        const runRes = await this.db.query<{
          status: string;
          scanner_name: string | null;
          scanner_version: string | null;
          ruleset_version: string | null;
          rejection_reason: string | null;
        }>(
          'SELECT status, scanner_name, scanner_version, ruleset_version, rejection_reason FROM runs WHERE id = $1 AND organization_id = $2',
          [input.runId, organizationId],
        );
        if (runRes.rows[0]) {
          diagnosticsBundle.runSummary = {
            status: runRes.rows[0].status,
            scannerName: runRes.rows[0].scanner_name,
            scannerVersion: runRes.rows[0].scanner_version,
            rulesetVersion: runRes.rows[0].ruleset_version,
            rejectionReason: runRes.rows[0].rejection_reason
              ? redactSensitiveText(runRes.rows[0].rejection_reason)
              : null,
          };
        }
      }
    }

    const descriptionRedacted = redactSensitiveText(input.description.trim());
    await this.db.query(
      `INSERT INTO support_tickets (
        id, organization_id, created_by_user_id, category, subject,
        description_redacted, project_id, run_id, diagnostics_bundle_json,
        status, priority, correlation_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'open','normal',$10)`,
      [
        ticketId,
        organizationId,
        actor.id,
        input.category,
        redactSensitiveText(input.subject.trim()),
        descriptionRedacted,
        input.projectId ?? null,
        input.runId ?? null,
        diagnosticsBundle ? JSON.stringify(diagnosticsBundle) : null,
        correlationId,
      ],
    );

    await this.audit.record({
      organizationId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.ticket_created',
      resourceType: 'support_ticket',
      resourceId: ticketId,
      correlationId,
      details: { category: input.category, attachedDiagnostics: Boolean(diagnosticsBundle) },
    });

    return {
      id: ticketId,
      organizationId,
      category: input.category,
      subject: redactSensitiveText(input.subject.trim()),
      descriptionRedacted,
      diagnosticsBundle,
      status: 'open',
      correlationId,
      createdAt: new Date().toISOString(),
    };
  }

  async listOrgTickets(actor: AuthUser, organizationId: string) {
    await this.auth.assertOrgRole(actor, organizationId);
    const res = await this.db.query<{
      id: string;
      category: string;
      subject: string;
      description_redacted: string;
      status: string;
      priority: string;
      correlation_id: string;
      diagnostics_bundle_json: Record<string, unknown> | null;
      created_at: Date | string;
    }>(
      'SELECT id, category, subject, description_redacted, status, priority, correlation_id, diagnostics_bundle_json, created_at FROM support_tickets WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 50',
      [organizationId],
    );
    return res.rows.map((t) => ({
      id: t.id,
      category: t.category,
      subject: t.subject,
      descriptionRedacted: t.description_redacted,
      status: t.status,
      priority: t.priority,
      correlationId: t.correlation_id,
      diagnosticsBundle: t.diagnostics_bundle_json,
      createdAt: new Date(t.created_at).toISOString(),
    }));
  }

  async getOrgTicket(actor: AuthUser, organizationId: string, ticketId: string) {
    await this.auth.assertOrgRole(actor, organizationId);
    const res = await this.db.query<{
      id: string;
      category: string;
      subject: string;
      description_redacted: string;
      status: string;
      priority: string;
      correlation_id: string;
      diagnostics_bundle_json: Record<string, unknown> | null;
      created_at: Date | string;
    }>(
      'SELECT * FROM support_tickets WHERE id = $1 AND organization_id = $2',
      [ticketId, organizationId],
    );
    if (!res.rows[0]) throw new NotFoundException('Support ticket not found.');
    const t = res.rows[0];
    return {
      id: t.id,
      category: t.category,
      subject: t.subject,
      descriptionRedacted: t.description_redacted,
      status: t.status,
      priority: t.priority,
      correlationId: t.correlation_id,
      diagnosticsBundle: t.diagnostics_bundle_json,
      createdAt: new Date(t.created_at).toISOString(),
    };
  }
}
