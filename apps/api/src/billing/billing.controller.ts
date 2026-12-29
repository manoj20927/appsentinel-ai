import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  CancelSubscriptionSchema,
  ChangePlanSchema,
  CreateCheckoutSessionSchema,
  UpdateSpendingPolicySchema,
} from '@appsentinel/contracts';
import { BillingService } from './billing.service.js';
import { SessionAuthGuard, type AuthenticatedRequest } from '../auth/auth.guard.js';
import { parseOrThrow } from '../common/zod-pipe.js';

const PreflightSchema = z.object({
  artifactSizeBytes: z.number().int().positive().max(104_857_600),
});

const SandboxCompleteSchema = z.object({
  providerSessionRef: z.string().min(5),
  outcome: z.enum(['paid', 'failed']).default('paid'),
});

@Controller('v1')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('plans')
  async listPlans() {
    return this.billing.getPublicPlanCatalog();
  }

  @Get('organizations/:id/billing/status')
  @UseGuards(SessionAuthGuard)
  async getStatus(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    return this.billing.getBillingStatus(req.user!, organizationId);
  }

  @Get('organizations/:id/entitlements')
  @UseGuards(SessionAuthGuard)
  async getEntitlements(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    const status = await this.billing.getBillingStatus(req.user!, organizationId);
    return {
      organizationId,
      planTier: status.subscription.planTier,
      state: status.subscription.state,
      features: status.entitlements.features,
      quotas: status.entitlements.quotas,
      spendingPolicy: status.spendingPolicy,
    };
  }

  @Get('organizations/:id/billing/usage')
  @UseGuards(SessionAuthGuard)
  async getUsage(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    const status = await this.billing.getBillingStatus(req.user!, organizationId);
    return {
      organizationId,
      periodStart: status.subscription.currentPeriodStart,
      periodEnd: status.subscription.currentPeriodEnd,
      meters: status.usage,
      alerts: status.alerts,
      spendingPolicy: status.spendingPolicy,
    };
  }

  @Get('organizations/:id/billing/invoices')
  @UseGuards(SessionAuthGuard)
  async listInvoices(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    return this.billing.listInvoices(req.user!, organizationId);
  }

  @Post('organizations/:id/billing/preflight-estimate')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async preflightEstimate(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const { artifactSizeBytes } = parseOrThrow(PreflightSchema, body);
    return this.billing.preflightStaticScanEstimate(req.user!, organizationId, artifactSizeBytes);
  }

  @Post('organizations/:id/billing/checkout-session')
  @UseGuards(SessionAuthGuard)
  async createCheckout(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CreateCheckoutSessionSchema, body);
    return this.billing.createCheckoutSession(req.user!, organizationId, parsed);
  }

  @Post('organizations/:id/billing/sandbox-complete')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async completeSandboxCheckout(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(SandboxCompleteSchema, body);
    return this.billing.completeSandboxCheckout(
      req.user!,
      organizationId,
      parsed.providerSessionRef,
      parsed.outcome,
    );
  }

  @Post('organizations/:id/billing/portal-session')
  @UseGuards(SessionAuthGuard)
  async createPortal(@Req() req: AuthenticatedRequest, @Param('id') organizationId: string) {
    return this.billing.createPortalSession(req.user!, organizationId);
  }

  @Post('organizations/:id/billing/change-plan')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async changePlan(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(ChangePlanSchema, body);
    return this.billing.changePlan(req.user!, organizationId, parsed);
  }

  @Post('organizations/:id/billing/cancel')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(CancelSubscriptionSchema, body);
    return this.billing.cancelSubscription(req.user!, organizationId, parsed);
  }

  @Put('organizations/:id/spending-policy')
  @UseGuards(SessionAuthGuard)
  async updateSpendingPolicy(
    @Req() req: AuthenticatedRequest,
    @Param('id') organizationId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(UpdateSpendingPolicySchema, body);
    return this.billing.updateSpendingPolicy(req.user!, organizationId, parsed);
  }

  @Post('billing/webhooks/:provider')
  @HttpCode(200)
  async handleWebhook(
    @Param('provider') provider: string,
    @Req() req: AuthenticatedRequest & { rawBody?: Buffer },
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: unknown,
  ) {
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(body);
    return this.billing.processWebhook(provider, rawBody, headers);
  }
}
