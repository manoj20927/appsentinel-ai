import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { UpdateFeatureFlagSchema } from '@appsentinel/contracts';
import { AdminService } from './admin.service.js';
import { SessionAuthGuard, type AuthenticatedRequest } from '../auth/auth.guard.js';
import { parseOrThrow } from '../common/zod-pipe.js';

const RetryJobSchema = z.object({
  reason: z.string().min(6).max(300),
});

const UpdateTicketStatusSchema = z.object({
  status: z.enum(['open', 'waiting', 'in_progress', 'resolved']),
});

@Controller('v1/admin')
@UseGuards(SessionAuthGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('overview')
  async overview(@Req() req: AuthenticatedRequest) {
    return this.admin.getOverview(req.user!);
  }

  @Get('customers')
  async customers(@Req() req: AuthenticatedRequest) {
    return this.admin.listCustomers(req.user!);
  }

  @Get('billing')
  async billing(@Req() req: AuthenticatedRequest) {
    return this.admin.getBillingOperations(req.user!);
  }

  @Post('billing/reconcile')
  @HttpCode(200)
  async reconcile(@Req() req: AuthenticatedRequest) {
    return this.admin.triggerReconciliation(req.user!);
  }

  @Get('usage')
  async usage(@Req() req: AuthenticatedRequest) {
    return this.admin.getUsageOperations(req.user!);
  }

  @Get('jobs')
  async jobs(@Req() req: AuthenticatedRequest) {
    return this.admin.listJobs(req.user!);
  }

  @Post('jobs/:runId/retry')
  @HttpCode(200)
  async retryJob(
    @Req() req: AuthenticatedRequest,
    @Param('runId') runId: string,
    @Body() body: unknown,
  ) {
    const { reason } = parseOrThrow(RetryJobSchema, body);
    return this.admin.retryFailedJob(req.user!, runId, reason);
  }

  @Get('rules')
  async rules(@Req() req: AuthenticatedRequest) {
    return this.admin.getRulesCatalog(req.user!);
  }

  @Get('flags')
  async flags(@Req() req: AuthenticatedRequest) {
    return this.admin.listFeatureFlags(req.user!);
  }

  @Patch('flags/:key')
  async updateFlag(
    @Req() req: AuthenticatedRequest,
    @Param('key') key: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(UpdateFeatureFlagSchema, body);
    return this.admin.updateFeatureFlag(req.user!, key, parsed);
  }

  @Get('support')
  async support(@Req() req: AuthenticatedRequest) {
    return this.admin.listSupportTickets(req.user!);
  }

  @Patch('support/:ticketId')
  async updateTicket(
    @Req() req: AuthenticatedRequest,
    @Param('ticketId') ticketId: string,
    @Body() body: unknown,
  ) {
    const { status } = parseOrThrow(UpdateTicketStatusSchema, body);
    return this.admin.updateSupportTicketStatus(req.user!, ticketId, status);
  }

  @Get('audit')
  async audit(@Req() req: AuthenticatedRequest, @Query('organizationId') organizationId?: string) {
    return this.admin.listAuditEvents(req.user!, organizationId);
  }
}
