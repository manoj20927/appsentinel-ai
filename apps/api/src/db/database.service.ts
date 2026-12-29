import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PGlite } from '@electric-sql/pglite';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface DbQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<DbQueryResult<T>>;
}

@Injectable()
export class DatabaseService implements DbExecutor, OnModuleDestroy {
  private pool: Pool | null = null;
  private pglite: PGlite | null = null;
  private txChain: Promise<void> = Promise.resolve();
  private initialized = false;
  private pgliteLockFile: string | null = null;
  public readonly driverKind: 'postgres' | 'pglite';
  public readonly databaseUrl: string;

  constructor() {
    this.databaseUrl = process.env.DATABASE_URL ?? 'pglite://./.appsentinel-data/pglite';
    this.driverKind =
      this.databaseUrl.startsWith('postgresql://') || this.databaseUrl.startsWith('postgres://')
        ? 'postgres'
        : 'pglite';
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.driverKind === 'postgres') {
      this.pool = new Pool({ connectionString: this.databaseUrl });
    } else {
      const target = this.databaseUrl.replace(/^pglite:\/\//, '');
      if (target === ':memory:' || target === 'memory://') {
        this.pglite = new PGlite();
      } else {
        const resolved = resolve(target);
        mkdirSync(dirname(resolved), { recursive: true });

        // Guard against two simultaneous local API processes corrupting the same PGlite WAL directory
        // Store the lock file OUTSIDE `resolved` so Postgres initdb sees a clean empty directory on first init!
        const appLockPath = `${resolved}.owner.pid`;
        if (existsSync(appLockPath)) {
          const existingPid = Number(readFileSync(appLockPath, 'utf8').trim());
          if (Number.isInteger(existingPid) && existingPid > 0 && existingPid !== process.pid) {
            let alive = false;
            try {
              process.kill(existingPid, 0);
              alive = true;
            } catch {
              alive = false;
            }
            if (alive) {
              throw new Error(
                `Another AppSentinel API process (PID ${existingPid}) is already using ${resolved}. Stop it before starting a second instance.`,
              );
            }
          }
        }
        writeFileSync(appLockPath, String(process.pid), 'utf8');
        this.pgliteLockFile = appLockPath;

        if (existsSync(resolved)) {
          for (const stale of ['postmaster.pid', '.s.PGSQL.5432.lock.out']) {
            const lockPath = join(resolved, stale);
            if (existsSync(lockPath)) {
              rmSync(lockPath, { force: true });
            }
          }
        }

        try {
          this.pglite = await PGlite.create(resolved);
        } catch (err) {
          if (process.env.NODE_ENV === 'production') {
            throw err;
          }
          // In local dev/sandbox only: quarantine an unrecoverable PGlite WAL after SIGKILL/dual-open and re-init cleanly
          const quarantineDir = `${resolved}.corrupt.${Date.now()}`;
          console.warn(
            `[DatabaseService] Local dev PGlite WAL was interrupted; quarantining to ${quarantineDir} and re-initializing a clean local database.`,
          );
          if (existsSync(resolved)) {
            renameSync(resolved, quarantineDir);
          }
          this.pglite = await PGlite.create(resolved);
        }
      }
      if (this.pglite && !this.pgliteLockFile) {
        await this.pglite.waitReady;
      }
    }
    await this.runMigrations();
    this.initialized = true;
  }

  private async runMigrations(): Promise<void> {
    const migrationsDir = join(__dirname, 'migrations');
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    if (this.pglite) {
      await this.pglite.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      for (const file of files) {
        const check = await this.pglite.query<{ version: string }>(
          'SELECT version FROM schema_migrations WHERE version = $1',
          [file],
        );
        if (check.rows.length === 0) {
          const sql = readFileSync(join(migrationsDir, file), 'utf8');
          await this.pglite.exec(sql);
          await this.pglite.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        }
      }
    } else if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);
        for (const file of files) {
          const check = await client.query<{ version: string }>(
            'SELECT version FROM schema_migrations WHERE version = $1',
            [file],
          );
          if (check.rows.length === 0) {
            const sql = readFileSync(join(migrationsDir, file), 'utf8');
            await client.query('BEGIN');
            await client.query(sql);
            await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
            await client.query('COMMIT');
          }
        }
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }
  }

  async query<T extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<DbQueryResult<T>> {
    if (!this.initialized) {
      await this.init();
    }
    if (this.pglite) {
      const res = await this.pglite.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    }
    if (!this.pool) {
      throw new Error('Database pool not initialized');
    }
    const res = await this.pool.query<T>(sql, params);
    return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
  }

  async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    if (!this.initialized) {
      await this.init();
    }
    if (this.pglite) {
      // Serialize PGlite transactions cleanly so concurrent reservation calls behave like row-locked Postgres transactions
      const run = async (): Promise<T> => {
        const db = this.pglite!;
        return db.transaction(async (pgTx) => {
          const executor: DbExecutor = {
            async query<R extends QueryResultRow = Record<string, unknown>>(
              sql: string,
              params: unknown[] = [],
            ): Promise<DbQueryResult<R>> {
              const res = await pgTx.query<R>(sql, params);
              return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
            },
          };
          return fn(executor);
        });
      };

      const prev = this.txChain;
      let release!: () => void;
      this.txChain = new Promise<void>((resolveLock) => {
        release = resolveLock;
      });
      await prev;
      try {
        return await run();
      } finally {
        release();
      }
    }

    const client: PoolClient = await this.pool!.connect();
    try {
      await client.query('BEGIN');
      const executor: DbExecutor = {
        async query<R extends QueryResultRow = Record<string, unknown>>(
          sql: string,
          params: unknown[] = [],
        ): Promise<DbQueryResult<R>> {
          const res = await client.query<R>(sql, params);
          return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const out = await fn(executor);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
    if (this.pglite) {
      await this.pglite.close();
      this.pglite = null;
    }
    if (this.pgliteLockFile && existsSync(this.pgliteLockFile)) {
      rmSync(this.pgliteLockFile, { force: true });
      this.pgliteLockFile = null;
    }
    this.initialized = false;
  }
}
