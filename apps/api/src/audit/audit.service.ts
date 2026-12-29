import { Injectable } from '@nestjs/common';
import { redactSensitiveText } from '@appsentinel/rules';
import { DatabaseService, type DbExecutor } from '../db/database.service.js';
import { newCorrelationId, newUuid } from '../common/crypto.js';

export interface AuditRecordInput {
  organizationId?: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  correlationId?: string;
  details?: Record<string, unknown>;
}

function sanitizeJson(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input) return {};
  const raw = JSON.stringify(input);
  return JSON.parse(redactSensitiveText(raw)) as Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  async record(input: AuditRecordInput, executor?: DbExecutor): Promise<string> {
    const db = executor ?? this.db;
    const id = newUuid();
    const correlationId = input.correlationId ?? newCorrelationId();
    await db.query(
      `INSERT INTO audit_events (
        id, organization_id, actor_user_id, actor_email, actor_role,
        action, resource_type, resource_id, correlation_id, details_json
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
      [
        id,
        input.organizationId ?? null,
        input.actorUserId ?? null,
        input.actorEmail ?? null,
        input.actorRole,
        input.action,
        input.resourceType,
        input.resourceId ?? null,
        correlationId,
        JSON.stringify(sanitizeJson(input.details)),
      ],
    );
    return correlationId;
  }

  async recordBilling(
    input: {
      organizationId?: string | null;
      actorUserId?: string | null;
      actorRole: string;
      action: string;
      reason: string;
      correlationId?: string;
      metadata?: Record<string, unknown>;
    },
    executor?: DbExecutor,
  ): Promise<string> {
    const db = executor ?? this.db;
    const correlationId = input.correlationId ?? newCorrelationId();
    await db.query(
      `INSERT INTO billing_audit_events (
        id, organization_id, actor_user_id, actor_role, action, reason, correlation_id, metadata_json
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [
        newUuid(),
        input.organizationId ?? null,
        input.actorUserId ?? null,
        input.actorRole,
        input.action,
        redactSensitiveText(input.reason),
        correlationId,
        JSON.stringify(sanitizeJson(input.metadata)),
      ],
    );
    await this.record(
      {
        organizationId: input.organizationId ?? null,
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole,
        action: `billing.${input.action}`,
        resourceType: 'billing',
        correlationId,
        details: { reason: input.reason, ...(input.metadata ?? {}) },
      },
      executor,
    );
    return correlationId;
  }
}
