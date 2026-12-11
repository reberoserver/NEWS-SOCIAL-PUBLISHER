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

class SqliteDbClient implements DbClient {
  public readonly dialect: DbDialect = 'sqlite';
  private db: NodeSqliteDatabaseSync;
  private txQueue: Promise<void> = Promise.resolve();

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

  async query<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...normalizeSqlValues(params)) as T[];
  }

  async get<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | undefined> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeSqlValues(params));
    return row as T | undefined;
  }

  async run(sql: string, params: unknown[] = []): Promise<DbRunResult> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...normalizeSqlValues(params));
    return { changes: Number(res.changes ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    const prev = this.txQueue;
    let release!: () => void;
    this.txQueue = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    const txClient: DbClient = {
      dialect: 'sqlite',
      query: (sql, params) => this.query(sql, params),
      get: (sql, params) => this.get(sql, params),
      run: (sql, params) => this.run(sql, params),
      exec: (sql) => this.exec(sql),
      transaction: async <U>(nested: (inner: DbClient) => Promise<U>) => nested(txClient),
      close: async () => {},
    };

    try {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(txClient);
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure if already aborted
        }
        throw err;
      }
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    this.db.close();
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

  async query<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return res.rows as T[];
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
        return res.rows as R[];
      },
      get: async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return res.rows[0] as R | undefined;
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
    try {
      await db.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.run('INSERT INTO schema_migrations (version) VALUES (?)', [file]);
      });
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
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

export async function getDb(): Promise<DbClient> {
  if (globalDb.__newsplusDb) return globalDb.__newsplusDb;
  if (globalDb.__newsplusDbInit) return globalDb.__newsplusDbInit;

  globalDb.__newsplusDbInit = (async () => {
    const pgUrl = process.env['DATABASE_URL']?.trim();
    let client: DbClient;
    if (pgUrl) {
      client = new PostgresDbClient(pgUrl);
      setActiveSqlitePath(undefined);
    } else {
      const configured = getConfiguredSqlitePath().value || './data/newsplus_publisher.db';
      const resolvedSqlitePath = path.resolve(process.cwd(), configured);
      client = await SqliteDbClient.open(resolvedSqlitePath);
      setActiveSqlitePath(resolvedSqlitePath);
    }

    await runMigrations(client);
    globalDb.__newsplusDb = client;
    return client;
  })();

  return globalDb.__newsplusDbInit;
}

export async function closeDb(): Promise<void> {
  if (globalDb.__newsplusDb) {
    await globalDb.__newsplusDb.close();
    globalDb.__newsplusDb = undefined;
  }
  globalDb.__newsplusDbInit = undefined;
  setActiveSqlitePath(undefined);
}

