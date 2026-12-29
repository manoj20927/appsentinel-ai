import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  CreateProjectSchema,
  CreateReleaseSchema,
  CreateRunSchema,
  CreateScopeSchema,
  CreateSupportTicketSchema,
  CreateUploadSessionSchema,
  GateOverrideSchema,
  UpdateFindingStatusSchema,
} from '@appsentinel/contracts';
import { ScansService, type RunEventBroadcast } from './scans.service.js';
import { SupportService } from '../support/support.service.js';
import { SessionAuthGuard, type AuthenticatedRequest } from '../auth/auth.guard.js';
import { parseOrThrow } from '../common/zod-pipe.js';

@Controller('v1')
@UseGuards(SessionAuthGuard)
export class ScansController {
  constructor(
    private readonly scans: ScansService,
    private readonly support: SupportService,
  ) {}

  @Post('organizations/:id/projects')
  async createProject(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CreateProjectSchema, body);
    return this.scans.createProject(req.user!, organizationId, parsed);
  }

  @Get('organizations/:id/projects')
  async listProjects(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    return this.scans.listProjects(req.user!, organizationId);
  }

  @Get('projects/:id')
  async getProject(@Req() req: AuthenticatedRequest, @Param('id') projectId: string) {
    return this.scans.getProject(req.user!, projectId);
  }

  @Post('projects/:id/scopes')
  async createScope(
    @Req() req: AuthenticatedRequest,
    @Param('id') projectId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CreateScopeSchema, body);
    return this.scans.createScope(req.user!, projectId, parsed);
  }

  @Get('projects/:id/scopes')
  async listScopes(@Req() req: AuthenticatedRequest, @Param('id') projectId: string) {
    return this.scans.listScopes(req.user!, projectId);
  }

  @Post('projects/:id/artifacts/upload-session')
  async createUploadSession(
    @Req() req: AuthenticatedRequest,
    @Param('id') projectId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CreateUploadSessionSchema, body);
    return this.scans.createUploadSession(req.user!, projectId, parsed);
  }

  @Put('artifacts/:id/upload')
  async uploadArtifact(@Req() req: AuthenticatedRequest, @Param('id') artifactId: string) {
    const raw = Buffer.isBuffer(req.body)
      ? req.body
      : typeof req.body === 'string'
        ? Buffer.from(req.body, 'base64')
        : Buffer.alloc(0);
    return this.scans.uploadArtifactContent(req.user!, artifactId, raw);
  }

  @Post('artifacts/:id/complete')
  @HttpCode(200)
  async completeArtifact(@Req() req: AuthenticatedRequest, @Param('id') artifactId: string) {
    return this.scans.completeArtifactUpload(req.user!, artifactId);
  }

  @Post('projects/:id/releases')
  async createRelease(
    @Req() req: AuthenticatedRequest,
    @Param('id') projectId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CreateReleaseSchema, body);
    return this.scans.createRelease(req.user!, projectId, parsed);
  }

  @Get('projects/:id/releases')
  async listReleases(@Req() req: AuthenticatedRequest, @Param('id') projectId: string) {
    return this.scans.listReleases(req.user!, projectId);
  }

  @Post('releases/:id/runs')
  async createRun(
    @Req() req: AuthenticatedRequest,
    @Param('id') releaseId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CreateRunSchema, body);
    return this.scans.createRun(req.user!, releaseId, parsed);
  }

  @Get('projects/:id/runs')
  async listRuns(@Req() req: AuthenticatedRequest, @Param('id') projectId: string) {
    return this.scans.listProjectRuns(req.user!, projectId);
  }

  @Get('runs/:id')
  async getRun(@Req() req: AuthenticatedRequest, @Param('id') runId: string) {
    return this.scans.getRun(req.user!, runId);
  }

  /**
   * Authenticated Server-Sent Events (SSE) stream for live scan state transitions.
   */
  @Get('runs/:id/events')
  async streamRunEvents(
    @Req() req: AuthenticatedRequest,
    @Param('id') runId: string,
    @Res() res: Response,
  ) {
    const run = await this.scans.getRun(req.user!, runId);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (evt: unknown) => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    for (const past of run.events) {
      writeEvent(past);
    }

    const terminal = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'REJECTED', 'CANCELLED']);
    if (terminal.has(run.status)) {
      res.end();
      return;
    }

    const listener = (evt: RunEventBroadcast) => {
      writeEvent(evt);
      if (terminal.has(evt.state)) {
        cleanup();
        res.end();
      }
    };

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 10_000);

    const cleanup = () => {
      clearInterval(heartbeat);
      this.scans.events.off(`run:${runId}`, listener);
    };

    this.scans.events.on(`run:${runId}`, listener);
    req.on('close', cleanup);
  }

  @Post('runs/:id/cancel')
  @HttpCode(200)
  async cancelRun(@Req() req: AuthenticatedRequest, @Param('id') runId: string) {
    return this.scans.cancelRun(req.user!, runId);
  }

  @Get('runs/:id/coverage')
  async getCoverage(@Req() req: AuthenticatedRequest, @Param('id') runId: string) {
    return this.scans.getRunCoverage(req.user!, runId);
  }

  @Get('releases/:id/findings')
  async listFindings(@Req() req: AuthenticatedRequest, @Param('id') releaseId: string) {
    return this.scans.listReleaseFindings(req.user!, releaseId);
  }

  @Get('findings/:id')
  async getFinding(@Req() req: AuthenticatedRequest, @Param('id') findingId: string) {
    return this.scans.getFinding(req.user!, findingId);
  }

  @Patch('findings/:id/status')
  async updateFinding(
    @Req() req: AuthenticatedRequest,
    @Param('id') findingId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(UpdateFindingStatusSchema, body);
    return this.scans.updateFindingStatus(req.user!, findingId, parsed);
  }

  @Get('projects/:id/compare')
  async compareReleases(
    @Req() req: AuthenticatedRequest,
    @Param('id') projectId: string,
    @Query('base') baseId: string,
    @Query('candidate') candidateId: string,
  ) {
    if (!baseId || !candidateId) {
      throw new BadRequestException('Both base and candidate release IDs are required.');
    }
    return this.scans.compareProjectReleases(req.user!, projectId, baseId, candidateId);
  }

  @Get('releases/:id/gate')
  async getGate(@Req() req: AuthenticatedRequest, @Param('id') releaseId: string) {
    return this.scans.getReleaseGate(req.user!, releaseId);
  }

  @Post('releases/:id/gate/override')
  @HttpCode(200)
  async overrideGate(
    @Req() req: AuthenticatedRequest,
    @Param('id') releaseId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(GateOverrideSchema, body);
    return this.scans.overrideReleaseGate(req.user!, releaseId, parsed);
  }

  @Get('releases/:id/report')
  async exportReport(
    @Req() req: AuthenticatedRequest,
    @Param('id') releaseId: string,
    @Query('format') format: string = 'json',
    @Res() res: Response,
  ) {
    const fmt = format === 'html' ? 'html' : 'json';
    const out = await this.scans.generateReleaseReport(req.user!, releaseId, fmt);
    res.setHeader('Content-Type', out.contentType);
    if (fmt === 'html') {
      res.send(out.body);
    } else {
      res.json(out.body);
    }
  }

  // ---- Customer Support Tickets ----

  @Post('organizations/:id/support/tickets')
  async createSupportTicket(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CreateSupportTicketSchema, body);
    return this.support.createTicket(req.user!, organizationId, parsed);
  }

  @Get('organizations/:id/support/tickets')
  async listSupportTickets(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    return this.support.listOrgTickets(req.user!, organizationId);
  }

  @Get('organizations/:id/support/tickets/:ticketId')
  async getSupportTicket(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Param('ticketId') ticketId: string,
  ) {
    return this.support.getOrgTicket(req.user!, organizationId, ticketId);
  }
}
