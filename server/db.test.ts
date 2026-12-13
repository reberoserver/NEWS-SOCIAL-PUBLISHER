import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { afterEach, beforeEach } from 'node:test';
import type { Pool } from 'pg';
import {
  closeDb,
  getDb,
  POSTGRES_FATAL_PREFIX,
  PostgresDbClient,
  runMigrations,
  sanitizeDbErrorMessage,
  type DbClient,
} from './db.ts';
import { getActiveSqlitePath } from './runtimeConfig.ts';
import { resetRuntimeConfigForTesting } from './settingsStore.ts';

let tempDir = '';
let tempSqlitePath = '';
let originalDbUrl: string | undefined;
let originalSqlitePath: string | undefined;
let originalBootstrapPath: string | undefined;

beforeEach(async () => {
  originalDbUrl = process.env['DATABASE_URL'];
  originalSqlitePath = process.env['SQLITE_PATH'];
  originalBootstrapPath = process.env['BOOTSTRAP_CONFIG_PATH'];

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsplus-db-failclosed-'));
  tempSqlitePath = path.join(tempDir, 'sqlite-check.db');

  delete process.env['DATABASE_URL'];
  process.env['SQLITE_PATH'] = tempSqlitePath;
  process.env['BOOTSTRAP_CONFIG_PATH'] = path.join(tempDir, '.bootstrap-config.json');

  await closeDb();
  resetRuntimeConfigForTesting();
});

afterEach(async () => {
  await closeDb();
  resetRuntimeConfigForTesting();

  if (originalDbUrl !== undefined) process.env['DATABASE_URL'] = originalDbUrl;
  else delete process.env['DATABASE_URL'];
  if (originalSqlitePath !== undefined) process.env['SQLITE_PATH'] = originalSqlitePath;
  else delete process.env['SQLITE_PATH'];
  if (originalBootstrapPath !== undefined) process.env['BOOTSTRAP_CONFIG_PATH'] = originalBootstrapPath;
  else delete process.env['BOOTSTRAP_CONFIG_PATH'];

  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

function createControlledPostgresMock(options: {
  failOnSelect1?: Error;
  failOnMigrationFile?: string;
} = {}): {
  client: DbClient;
  state: {
    closed: boolean;
    select1Checked: boolean;
    appliedVersions: string[];
    executedSqls: string[];
    appSettings: Map<string, string>;
  };
} {
  const state = {
    closed: false,
    select1Checked: false,
    appliedVersions: [] as string[],
    executedSqls: [] as string[],
    appSettings: new Map<string, string>(),
  };

  const client: DbClient = {
    dialect: 'postgres',
    async query<T extends Record<string, unknown>>(_sql: string): Promise<T[]> {
      return [];
    },
    async get<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      if (sql.includes('SELECT 1')) {
        state.select1Checked = true;
        if (options.failOnSelect1) throw options.failOnSelect1;
        return { ok: 1 } as unknown as T;
      }
      if (sql.includes('FROM schema_migrations')) {
        const version = String(params[0] || '');
        if (state.appliedVersions.includes(version)) {
          return { version } as unknown as T;
        }
        return undefined;
      }
      if (sql.includes('FROM app_settings')) {
        const key = String(params[0] || '');
        if (state.appSettings.has(key)) {
          return { key } as unknown as T;
        }
        return undefined;
      }
      return undefined;
    },
    async run(sql: string, params: unknown[] = []) {
      if (sql.includes('INSERT INTO schema_migrations')) {
        state.appliedVersions.push(String(params[0] || ''));
        return { changes: 1 };
      }
      if (sql.includes('INSERT INTO app_settings')) {
        state.appSettings.set(String(params[0] || ''), String(params[1] || ''));
        return { changes: 1 };
      }
      return { changes: 0 };
    },
    async exec(sql: string) {
      if (options.failOnMigrationFile && sql.includes(options.failOnMigrationFile)) {
        throw new Error(`simulated failure while executing ${options.failOnMigrationFile}`);
      }
      state.executedSqls.push(sql);
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      return fn(client);
    },
    async close() {
      state.closed = true;
    },
  };

  return { client, state };
}

test('no DATABASE_URL (and whitespace-only DATABASE_URL) initializes SQLite normally', async () => {
  const db1 = await getDb();
  assert.equal(db1.dialect, 'sqlite');
  assert.equal(getActiveSqlitePath(), path.resolve(tempSqlitePath));
  assert.equal(fs.existsSync(tempSqlitePath), true);

  const migrations = await db1.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version ASC',
  );
  assert.equal(migrations.length, 10);

  // Whitespace-only DATABASE_URL is treated as absent -> SQLite still opens cleanly
  await closeDb();
  const wsPath = path.join(tempDir, 'whitespace.db');
  process.env['SQLITE_PATH'] = wsPath;
  process.env['DATABASE_URL'] = '   \t\n  ';
  const db2 = await getDb();
  assert.equal(db2.dialect, 'sqlite');
  assert.equal(fs.existsSync(wsPath), true);
});

test('valid PostgreSQL configuration selects PostgreSQL and never opens SQLite', async () => {
  process.env['DATABASE_URL'] = 'postgresql://newsplus:SecretPass#2026@db.internal:5432/newsplus_prod';
  let sqliteOpenCalls = 0;
  const { client: mockPg, state } = createControlledPostgresMock();

  const db = await getDb({
    createPostgresClient: () => mockPg,
    openSqliteClient: async () => {
      sqliteOpenCalls += 1;
      throw new Error('SQLite should never be opened when DATABASE_URL is set');
    },
  });

  assert.equal(db.dialect, 'postgres');
  assert.equal(sqliteOpenCalls, 0);
  assert.equal(fs.existsSync(tempSqlitePath), false);
  assert.equal(getActiveSqlitePath(), undefined);
  assert.equal(state.select1Checked, true);
  assert.equal(state.closed, false);
  assert.deepEqual(state.appliedVersions, [
    '001_initial.sql',
    '002_indexes_and_validation.sql',
    '003_oauth_and_worker_locks.sql',
    '004_system_settings.sql',
    '005_multi_platform.sql',
    '006_multi_account_uniqueness.sql',
    '007_auto_scheduler.sql',
    '008_hourly_default_schedule.sql',
    '009_autonomous_20min_newsroom.sql',
    '010_phase2_housekeeping_and_optimization.sql',
  ]);
});

test('PostgreSQL connection failure rejects with fatal error, closes pool, redacts secrets, and never falls back to SQLite', async () => {
  const secretUrl = 'postgresql://prod_admin:UltraSecretPgPass!99@10.0.0.25:5432/newsplus_live';
  process.env['DATABASE_URL'] = secretUrl;

  let poolEndCalled = false;
  let sqliteOpenCalls = 0;

  // Simulate pg.Pool throwing an error whose message leaks connection URI / AggregateError
  const fakePool = {
    async query() {
      const inner = new Error(`connect ECONNREFUSED 10.0.0.25:5432 for ${secretUrl}`);
      const agg = new AggregateError([inner], '');
      (agg as AggregateError & { code?: string }).code = 'ECONNREFUSED';
      throw agg;
    },
    async end() {
      poolEndCalled = true;
    },
  } as unknown as Pool;

  await assert.rejects(
    () =>
      getDb({
        createPostgresClient: (conn) => new PostgresDbClient(conn, fakePool),
        openSqliteClient: async () => {
          sqliteOpenCalls += 1;
          throw new Error('SQLite fallback must never execute');
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message.startsWith(POSTGRES_FATAL_PREFIX), true);
      assert.equal(err.message.includes('ECONNREFUSED'), true);
      assert.equal(err.message.includes('UltraSecretPgPass!99'), false);
      assert.equal(err.message.includes(secretUrl), false);
      assert.equal((err as Error & { code?: string }).code, 'ECONNREFUSED');
      assert.ok(err.cause instanceof Error);
      assert.equal(err.cause.message.includes('UltraSecretPgPass!99'), false);
      return true;
    },
  );

  assert.equal(poolEndCalled, true);
  assert.equal(sqliteOpenCalls, 0);
  assert.equal(fs.existsSync(tempSqlitePath), false);
  assert.equal(getActiveSqlitePath(), undefined);
});

test('PostgreSQL migration failure rejects with fatal error, closes pool, and never opens SQLite', async () => {
  process.env['DATABASE_URL'] = 'postgresql://newsplus:MigSecret77@pg-host:5432/newsplus';
  let sqliteOpenCalls = 0;
  const { client: mockPg, state } = createControlledPostgresMock({
    failOnMigrationFile: 'PostgreSQL Per-Account Article Uniqueness (006)',
  });

  await assert.rejects(
    () =>
      getDb({
        createPostgresClient: () => mockPg,
        openSqliteClient: async () => {
          sqliteOpenCalls += 1;
          throw new Error('SQLite fallback must never execute');
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message.startsWith(POSTGRES_FATAL_PREFIX), true);
      assert.equal(err.message.includes('006_multi_account_uniqueness.sql'), true);
      assert.equal(err.message.includes('MigSecret77'), false);
      return true;
    },
  );

  assert.equal(state.select1Checked, true);
  assert.equal(state.closed, true);
  assert.equal(sqliteOpenCalls, 0);
  assert.equal(fs.existsSync(tempSqlitePath), false);
});

test('failed PostgreSQL initialization does not retain a cached broken client or stuck promise', async () => {
  process.env['DATABASE_URL'] = 'postgresql://newsplus:RetrySecret42@pg-host:5432/newsplus';

  const failing1 = createControlledPostgresMock({
    failOnSelect1: new Error('ECONNRESET during handshake'),
  });

  // Two concurrent callers while failing must both reject
  const settled = await Promise.allSettled([
    getDb({ createPostgresClient: () => failing1.client }),
    getDb({ createPostgresClient: () => failing1.client }),
  ]);
  assert.equal(settled[0].status, 'rejected');
  assert.equal(settled[1].status, 'rejected');
  assert.equal(failing1.state.closed, true);

  // Without calling closeDb(), a subsequent getDb() call must attempt fresh initialization rather than returning cached failure
  const succeeding = createControlledPostgresMock();
  const recovered = await getDb({
    createPostgresClient: () => succeeding.client,
  });
  assert.equal(recovered.dialect, 'postgres');
  assert.equal(succeeding.state.closed, false);
  assert.equal(succeeding.state.appliedVersions.length, 10);
});

test('SQLite and PostgreSQL migration sets stay synchronized and sanitizeDbErrorMessage strips all secret formats', async () => {
  const pgDir = path.resolve(process.cwd(), 'migrations', 'postgres');
  const sqliteDir = path.resolve(process.cwd(), 'migrations', 'sqlite');
  const pgFiles = fs.readdirSync(pgDir).filter((f) => f.endsWith('.sql')).sort();
  const sqliteFiles = fs.readdirSync(sqliteDir).filter((f) => f.endsWith('.sql')).sort();
  assert.deepEqual(pgFiles, sqliteFiles);
  assert.deepEqual(pgFiles, [
    '001_initial.sql',
    '002_indexes_and_validation.sql',
    '003_oauth_and_worker_locks.sql',
    '004_system_settings.sql',
    '005_multi_platform.sql',
    '006_multi_account_uniqueness.sql',
    '007_auto_scheduler.sql',
    '008_hourly_default_schedule.sql',
    '009_autonomous_20min_newsroom.sql',
    '010_phase2_housekeeping_and_optimization.sql',
  ]);

  // Verify idempotent SQLite migrations
  const db = await getDb();
  await runMigrations(db);
  const rows = await db.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version ASC');
  assert.deepEqual(
    rows.map((r) => r.version),
    sqliteFiles,
  );

  // Verify sanitizeDbErrorMessage strips embedded URIs, URL-encoded passwords, and key=value passwords
  const rawConn = 'postgres://admin:p%40ssSecret99@db.example.com:5432/prod?sslmode=require';
  const sanitized = sanitizeDbErrorMessage(
    new Error(`Failed for ${rawConn} password=p@ssSecret99 pass p@ssSecret99`),
    rawConn,
  );
  assert.equal(sanitized.includes('p%40ssSecret99'), false);
  assert.equal(sanitized.includes('p@ssSecret99'), false);
  assert.equal(sanitized.includes(rawConn), false);
});

test('PostgresDbClient normalizes Date columns to ISO-8601 strings, preserves literal ? in strings, and handles ON CONFLICT worker locks', async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const sampleDate = new Date('2026-12-11T15:30:00.000Z');
  const fakePool = {
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      return {
        rows: [{ id: 'p1', created_at: sampleDate, is_paused: false, title: 'What?' }],
        rowCount: 1,
      };
    },
    async connect() {
      return {
        async query(sql: string, params: unknown[] = []) {
          queries.push({ sql, params });
          if (sql.includes('INSERT INTO worker_locks')) {
            return { rows: [], rowCount: queries.filter((q) => q.sql.includes('INSERT INTO worker_locks')).length === 1 ? 1 : 0 };
          }
          return {
            rows: [{ id: 'p2', scheduled_at: sampleDate }],
            rowCount: 0,
          };
        },
        release() {},
      };
    },
    async end() {},
  } as unknown as Pool;

  const pg = new PostgresDbClient('postgresql://u:p@localhost:5432/db', fakePool);
  const row = await pg.get<{ id: string; created_at: string; is_paused: boolean }>(
    `SELECT * FROM posts WHERE title <> '?' AND is_paused = ? AND id = ?`,
    [false, 'p1'],
  );
  assert.equal(queries[0]?.sql, `SELECT * FROM posts WHERE title <> '?' AND is_paused = $1 AND id = $2`);
  assert.deepEqual(queries[0]?.params, [false, 'p1']);
  assert.equal(row?.created_at, '2026-12-11T15:30:00.000Z');
  assert.equal(row?.is_paused, false);

  const txRes = await pg.transaction(async (tx) => {
    const inside = await tx.get<{ id: string; scheduled_at: string }>('SELECT * FROM posts WHERE id = ?', ['p2']);
    const firstLock = await tx.run(
      'INSERT INTO worker_locks (lock_name, owner_token, acquired_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (lock_name) DO NOTHING',
      ['worker_tick', 'owner-1', sampleDate.toISOString(), sampleDate.toISOString()],
    );
    const secondLock = await tx.run(
      'INSERT INTO worker_locks (lock_name, owner_token, acquired_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (lock_name) DO NOTHING',
      ['worker_tick', 'owner-2', sampleDate.toISOString(), sampleDate.toISOString()],
    );
    return { inside, firstChanges: firstLock.changes, secondChanges: secondLock.changes };
  });
  assert.equal(txRes.inside?.scheduled_at, '2026-12-11T15:30:00.000Z');
  assert.equal(txRes.firstChanges, 1);
  assert.equal(txRes.secondChanges, 0);
});
