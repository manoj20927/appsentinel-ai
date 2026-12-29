import { Module } from '@nestjs/common';
import { DatabaseService } from './db/database.service.js';
import { AuditService } from './audit/audit.service.js';
import { AuthService } from './auth/auth.service.js';
import { SessionAuthGuard } from './auth/auth.guard.js';
import { AuthController } from './auth/auth.controller.js';
import { BillingService } from './billing/billing.service.js';
import { BillingController } from './billing/billing.controller.js';
import { StorageService } from './storage/storage.service.js';
import { ScansService } from './scans/scans.service.js';
import { ScansController } from './scans/scans.controller.js';
import { SupportService } from './support/support.service.js';
import { AdminService } from './admin/admin.service.js';
import { AdminController } from './admin/admin.controller.js';

@Module({
  controllers: [AuthController, BillingController, ScansController, AdminController],
  providers: [
    DatabaseService,
    AuditService,
    AuthService,
    SessionAuthGuard,
    BillingService,
    StorageService,
    ScansService,
    SupportService,
    AdminService,
  ],
})
export class AppModule {}
