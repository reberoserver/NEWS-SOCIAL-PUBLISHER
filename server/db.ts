import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as NodeSqliteDatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import { getConfiguredSqlitePath, setActiveSqlitePath } from './runtimeConfig.ts';

export type DbDialect = 'postgres' | 'sqlite';

export interface DbRunResult {
  changes: number;
}

export interface DbClient {
  dialect: DbDialect;
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<DbRunResult>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function toPgPlaceholders(sql: string): string {
  let index = 0;
  let inSingleQuote = false;
  let result = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && sql[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
      result += ch;
    } else if (ch === '?' && !inSingleQuote) {
      index += 1;
      result += `$${index}`;
    } else {
      result += ch;
    }
  }
  return result;
}

function normalizeSqlValues(params: unknown[]): (string | number | null | Uint8Array)[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    return p as string | number | null | Uint8Array;
  });
}

export class SqliteDbClient implements DbClient {
  public readonly dialect: DbDialect = 'sqlite';
  private db: NodeSqliteDatabaseSync;
  private connectionQueue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(db: NodeSqliteDatabaseSync) {
    this.db = db;
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  }

  static async open(filePath: string): Promise<SqliteDbClient> {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    let sqliteMod: typeof import('node:sqlite');
    try {
      sqliteMod = await import('node:sqlite');
    } catch {
      throw new Error(
        'SQLite fallback requires Node.js 22.5+ (built-in node:sqlite). Set DATABASE_URL to use PostgreSQL on Node 20.',
      );
    }
    const db = new sqliteMod.DatabaseSync(filePath);
    return new SqliteDbClient(db);
  }

  private withConnectionLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const prev = this.connectionQueue;
    let release!: () => void;
    this.connectionQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }

  private rawQuery<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
    const stmt = this.db.prepare(sql);
    return stmt.all(...normalizeSqlValues(params)) as T[];
  }

  private rawGet<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): T | undefined {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeSqlValues(params));
    return row as T | undefined;
  }

  private rawRun(sql: string, params: unknown[] = []): DbRunResult {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...normalizeSqlValues(params));
    return { changes: Number(res.changes ?? 0) };
  }

  private rawExec(sql: string): void {
    this.db.exec(sql);
  }

  async query<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.withConnectionLock(() => this.rawQuery<T>(sql, params));
  }

  async get<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | undefined> {
    return this.withConnectionLock(() => this.rawGet<T>(sql, params));
  }

  async run(sql: string, params: unknown[] = []): Promise<DbRunResult> {
    return this.withConnectionLock(() => this.rawRun(sql, params));
  }

  async exec(sql: string): Promise<void> {
    return this.withConnectionLock(() => this.rawExec(sql));
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    return this.withConnectionLock(async () => {
      let txActive = true;
      let savepointDepth = 0;

      const assertActive = () => {
        if (!txActive) {
          throw new Error('Transaction client cannot be used after the transaction has completed.');
        }
      };

      const txClient: DbClient = {
        dialect: 'sqlite',
        query: async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          assertActive();
          return this.rawQuery<R>(sql, params);
        },
        get: async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          assertActive();
          return this.rawGet<R>(sql, params);
        },
        run: async (sql: string, params: unknown[] = []) => {
          assertActive();
          return this.rawRun(sql, params);
        },
        exec: async (sql: string) => {
          assertActive();
          this.rawExec(sql);
        },
        transaction: async <U>(nested: (inner: DbClient) => Promise<U>) => {
          assertActive();
          savepointDepth += 1;
          const spName = `sp_${savepointDepth}`;
          this.rawExec(`SAVEPOINT ${spName}`);
          try {
            const innerResult = await nested(txClient);
            this.rawExec(`RELEASE SAVEPOINT ${spName}`);
            return innerResult;
          } catch (err) {
            try {
              this.rawExec(`ROLLBACK TO SAVEPOINT ${spName}`);
              this.rawExec(`RELEASE SAVEPOINT ${spName}`);
            } catch {
              // Ignore savepoint rollback failure if transaction was already aborted
            }
            throw err;
          }
        },
        close: async () => {},
      };

      this.rawExec('BEGIN IMMEDIATE');
      try {
        const result = await fn(txClient);
        this.rawExec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.rawExec('ROLLBACK');
        } catch {
          // Ignore rollback failure if already aborted
        }
        throw err;
      } finally {
        txActive = false;
      }
    });
  }

  async close(): Promise<void> {
    await this.withConnectionLock(() => {
      if (!this.closed) {
        this.closed = true;
        this.db.close();
      }
    });
  }
}

export class PostgresDbClient implements DbClient {
  public readonly dialect: DbDialect = 'postgres';
  private pool: Pool;

  constructor(connectionString: string, poolOverride?: Pool) {
    this.pool =
      poolOverride ??
      new Pool({
        connectionString,
        ssl:
          process.env['PGSSL'] === 'disable'
            ? false
            : process.env['NODE_ENV'] === 'production'
              ? { rejectUnauthorized: false }
              : false,
      });
  }

  private normalizeRow<T extends Record<string, unknown>>(row: T): T {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = v instanceof Date ? v.toISOString() : v;
    }
    return out as T;
  }

  async query<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return (res.rows as T[]).map((r) => this.normalizeRow(r));
  }

  async get<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | undefined> {
    const rows = await this.query<T>(sql, params);
    return rows[0];
  }

  async run(sql: string, params: unknown[] = []): Promise<DbRunResult> {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return { changes: res.rowCount ?? 0 };
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const txClient: DbClient = {
      dialect: 'postgres',
      query: async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return (res.rows as R[]).map((r) => this.normalizeRow(r));
      },
      get: async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        const first = res.rows[0] as R | undefined;
        return first ? this.normalizeRow(first) : undefined;
      },
      run: async (sql: string, params: unknown[] = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return { changes: res.rowCount ?? 0 };
      },
      exec: async (sql: string) => {
        await client.query(sql);
      },
      transaction: async <U>(nested: (inner: DbClient) => Promise<U>) => nested(txClient),
      close: async () => {},
    };
    try {
      await client.query('BEGIN');
      const result = await fn(txClient);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

const globalDb = globalThis as typeof globalThis & {
  __newsplusDb?: DbClient;
  __newsplusDbInit?: Promise<DbClient>;
};

export async function runMigrations(db: DbClient): Promise<void> {
  const dir = path.resolve(
    process.cwd(),
    'migrations',
    db.dialect === 'postgres' ? 'postgres' : 'sqlite',
  );
  if (!fs.existsSync(dir)) return;

  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  if (db.dialect === 'postgres') {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`,
    );
  } else {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')));`,
    );
  }

  for (const file of files) {
    const existing = await db.get<{ version: string }>(
      'SELECT version FROM schema_migrations WHERE version = ?',
      [file],
    );
    if (existing) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const needsForeignKeyOff =
      db.dialect === 'sqlite' && sql.includes('-- @disable_foreign_keys');
    try {
      if (needsForeignKeyOff) {
        await db.exec('PRAGMA foreign_keys = OFF;');
      }
      await db.transaction(async (tx) => {
        await tx.exec(sql);
        if (needsForeignKeyOff) {
          const fkViolations = await tx.query<Record<string, unknown>>('PRAGMA foreign_key_check;');
          if (fkViolations.length > 0) {
            throw new Error(
              `Foreign key integrity check failed after ${file}: ${JSON.stringify(fkViolations.slice(0, 5))}`,
            );
          }
        }
        await tx.run('INSERT INTO schema_migrations (version) VALUES (?)', [file]);
      });
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (needsForeignKeyOff) {
        await db.exec('PRAGMA foreign_keys = ON;').catch(() => {});
      }
    }
  }

  const defaults: Array<[string, string]> = [
    ['require_approval_for_all', 'true'],
    ['require_approval_for_ai', 'true'],
    ['auto_fetch_newsplus', 'true'],
    ['auto_draft_top_articles', 'false'],
    ['default_timezone', 'Africa/Kigali'],
    ['target_linkedin_profile_url', 'https://www.linkedin.com/in/musonijulius/'],
  ];
  for (const [key, value] of defaults) {
    const existing = await db.get<{ key: string }>(
      'SELECT key FROM app_settings WHERE key = ?',
      [key],
    );
    if (!existing) {
      await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
    }
  }
}

export const POSTGRES_FATAL_PREFIX =
  '[DATABASE-FATAL] PostgreSQL is configured but initialization failed. SQLite fallback is disabled to protect production data.';

export interface DbInitFactories {
  createPostgresClient?: (connectionString: string) => DbClient | Promise<DbClient>;
  openSqliteClient?: (sqlitePath: string) => Promise<DbClient>;
  runMigrationsFn?: (db: DbClient) => Promise<void>;
}

export function sanitizeDbErrorMessage(err: unknown, connectionString?: string): string {
  const parts: string[] = [];
  if (err instanceof Error) {
    if (err.message) parts.push(err.message);
    const code = (err as Error & { code?: unknown }).code;
    if (typeof code === 'string' && code && !parts.some((p) => p.includes(code))) {
      parts.push(`code=${code}`);
    }
    const aggregate = (err as Error & { errors?: unknown[] }).errors;
    if (Array.isArray(aggregate)) {
      for (const sub of aggregate) {
        if (sub instanceof Error && sub.message) parts.push(sub.message);
        else if (sub) parts.push(String(sub));
      }
    }
  } else if (err !== undefined && err !== null) {
    parts.push(String(err));
  }

  let msg = parts.filter(Boolean).join('; ') || 'Unknown database error';

  // Redact exact connection string and parsed password/userinfo if present
  if (connectionString) {
    const trimmed = connectionString.trim();
    if (trimmed) {
      msg = msg.split(trimmed).join('[REDACTED_DATABASE_URL]');
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.password) {
        msg = msg.split(parsed.password).join('[REDACTED]');
        try {
          const decoded = decodeURIComponent(parsed.password);
          if (decoded) msg = msg.split(decoded).join('[REDACTED]');
        } catch {
          // Ignore malformed percent-encoding
        }
      }
    } catch {
      // Ignore unparseable URI; regex passes below still redact userinfo
    }
  }

  // Redact any embedded postgres(ql)://user:pass@ URIs or keyword password= parameters
  msg = msg.replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3');
  msg = msg.replace(/(postgres(?:ql)?:\/\/)([^/\s@]+@)/gi, '$1[REDACTED]@');
  msg = msg.replace(/(password\s*=\s*)([^\s;&'"]+)/gi, '$1[REDACTED]');
  return msg;
}

export async function getDb(factories?: DbInitFactories): Promise<DbClient> {
  if (globalDb.__newsplusDb) return globalDb.__newsplusDb;
  if (globalDb.__newsplusDbInit) return globalDb.__newsplusDbInit;

  const initPromise = (async () => {
    const pgUrl = process.env['DATABASE_URL']?.trim();
    const runMigrate = factories?.runMigrationsFn ?? runMigrations;
    let client: DbClient | undefined;

    if (pgUrl) {
      try {
        setActiveSqlitePath(undefined);
        client = factories?.createPostgresClient
          ? await factories.createPostgresClient(pgUrl)
          : new PostgresDbClient(pgUrl);
        await client.get('SELECT 1 AS ok');
        await runMigrate(client);
        globalDb.__newsplusDb = client;
        return client;
      } catch (err) {
        if (client) {
          await client.close().catch(() => {});
        }
        globalDb.__newsplusDb = undefined;
        globalDb.__newsplusDbInit = undefined;
        setActiveSqlitePath(undefined);

        const safeDetail = sanitizeDbErrorMessage(err, pgUrl);
        console.error(`${POSTGRES_FATAL_PREFIX} ${safeDetail}`);
        const fatalError = new Error(`${POSTGRES_FATAL_PREFIX} Cause: ${safeDetail}`, {
          cause: new Error(safeDetail),
        }) as Error & { code?: string };
        const code = err instanceof Error ? (err as Error & { code?: unknown }).code : undefined;
        if (typeof code === 'string' && code) {
          fatalError.code = code;
        }
        throw fatalError;
      }
    }

    try {
      const configured = getConfiguredSqlitePath().value || './data/newsplus_publisher.db';
      const resolvedSqlitePath = path.resolve(process.cwd(), configured);
      client = factories?.openSqliteClient
        ? await factories.openSqliteClient(resolvedSqlitePath)
        : await SqliteDbClient.open(resolvedSqlitePath);
      setActiveSqlitePath(resolvedSqlitePath);
      await runMigrate(client);
      globalDb.__newsplusDb = client;
      return client;
    } catch (err) {
      if (client) {
        await client.close().catch(() => {});
      }
      globalDb.__newsplusDb = undefined;
      globalDb.__newsplusDbInit = undefined;
      setActiveSqlitePath(undefined);
      throw err;
    }
  })();

  globalDb.__newsplusDbInit = initPromise;
  return initPromise;
}

export async function closeDb(): Promise<void> {
  if (globalDb.__newsplusDb) {
    await globalDb.__newsplusDb.close();
    globalDb.__newsplusDb = undefined;
  }
  globalDb.__newsplusDbInit = undefined;
  setActiveSqlitePath(undefined);
}

