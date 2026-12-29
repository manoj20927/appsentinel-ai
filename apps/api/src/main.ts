import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { DatabaseService } from './db/database.service.js';
import { StorageService } from './storage/storage.service.js';
import { seedCatalogAndFlags } from './billing/seed-catalog.js';

export async function createConfiguredApp(opts?: {
  databaseUrl?: string;
  storageRoot?: string;
}): Promise<INestApplication> {
  if (opts?.databaseUrl) process.env.DATABASE_URL = opts.databaseUrl;
  if (opts?.storageRoot) process.env.STORAGE_ROOT = opts.storageRoot;

  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger: process.env.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'],
  });

  const db = app.get(DatabaseService);
  await db.init();
  await seedCatalogAndFlags(db);
  // Ensure storage root initialized
  app.get(StorageService);

  const dashboardOrigin = process.env.DASHBOARD_ORIGIN ?? 'http://localhost:3000';
  app.enableCors({
    origin: [dashboardOrigin, 'http://127.0.0.1:3000'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-AppSentinel-Billing-Signature',
      'X-Webhook-Signature',
    ],
  });

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cookieParser());

  // Preserve rawBody for HMAC webhook signature verification
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  // Accept raw APK binary uploads only on artifact upload route
  app.use(
    '/v1/artifacts',
    express.raw({
      type: ['application/octet-stream', 'application/vnd.android.package-archive'],
      limit: '60mb',
    }),
  );

  app.enableShutdownHooks();
  await app.init();
  return app;
}

const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith('main.ts') || process.argv[1].endsWith('main.js'));

if (isMain) {
  const port = Number(process.env.API_PORT ?? 4000);
  createConfiguredApp()
    .then(async (app) => {
      await app.listen(port, '127.0.0.1');
      console.log(`AppSentinel AI API listening on http://127.0.0.1:${port} (billing=${process.env.BILLING_MODE ?? 'sandbox'})`);
    })
    .catch((err) => {
      console.error('Failed to start AppSentinel AI API:', err);
      process.exit(1);
    });
}
