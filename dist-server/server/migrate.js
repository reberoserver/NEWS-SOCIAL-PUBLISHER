// server/migrate.ts
import "dotenv/config";

// server/db.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { Pool } from "pg";

// server/runtimeConfig.ts
import fs from "node:fs";
import path from "node:path";
var globalCfg = globalThis;
function getState() {
  if (!globalCfg.__newsplusRuntimeConfig) {
    globalCfg.__newsplusRuntimeConfig = {
      overrides: {},
      hydrated: false
    };
  }
  return globalCfg.__newsplusRuntimeConfig;
}
function getBootstrapConfigPath() {
  const custom = process.env["BOOTSTRAP_CONFIG_PATH"]?.trim();
  if (custom) return path.resolve(process.cwd(), custom);
  return path.resolve(process.cwd(), "data", ".bootstrap-config.json");
}
function readBootstrapConfig() {
  const cfgPath = getBootstrapConfigPath();
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function setActiveSqlitePath(resolvedPath) {
  getState().activeSqlitePath = resolvedPath;
}
function getConfiguredSqlitePath() {
  const bootstrap = readBootstrapConfig();
  if (bootstrap.sqlitePath && bootstrap.sqlitePath.trim()) {
    return {
      value: bootstrap.sqlitePath.trim(),
      source: "admin",
      updatedAt: bootstrap.sqlitePathUpdatedAt ?? null,
      updatedBy: bootstrap.sqlitePathUpdatedBy ?? ""
    };
  }
  const envVal = process.env["SQLITE_PATH"]?.trim();
  if (envVal) {
    return { value: envVal, source: "env", updatedAt: null, updatedBy: "" };
  }
  return {
    value: "./data/newsplus_publisher.db",
    source: "default",
    updatedAt: null,
    updatedBy: ""
  };
}

// server/db.ts
function toPgPlaceholders(sql) {
  let index = 0;
  let inSingleQuote = false;
  let result = "";
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && sql[i - 1] !== "\\") {
      inSingleQuote = !inSingleQuote;
      result += ch;
    } else if (ch === "?" && !inSingleQuote) {
      index += 1;
      result += `$${index}`;
    } else {
      result += ch;
    }
  }
  return result;
}
function normalizeSqlValues(params) {
  return params.map((p) => {
    if (p === void 0) return null;
    if (typeof p === "boolean") return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    return p;
  });
}
var SqliteDbClient = class _SqliteDbClient {
  constructor(db) {
    this.dialect = "sqlite";
    this.connectionQueue = Promise.resolve();
    this.closed = false;
    this.db = db;
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  }
  static async open(filePath) {
    const dir = path2.dirname(filePath);
    if (!fs2.existsSync(dir)) {
      fs2.mkdirSync(dir, { recursive: true });
    }
    let sqliteMod;
    try {
      sqliteMod = await import("node:sqlite");
    } catch {
      throw new Error(
        "SQLite fallback requires Node.js 22.5+ (built-in node:sqlite). Set DATABASE_URL to use PostgreSQL on Node 20."
      );
    }
    const db = new sqliteMod.DatabaseSync(filePath);
    return new _SqliteDbClient(db);
  }
  withConnectionLock(fn) {
    const prev = this.connectionQueue;
    let release;
    this.connectionQueue = new Promise((resolve) => {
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
  rawQuery(sql, params = []) {
    const stmt = this.db.prepare(sql);
    return stmt.all(...normalizeSqlValues(params));
  }
  rawGet(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeSqlValues(params));
    return row;
  }
  rawRun(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...normalizeSqlValues(params));
    return { changes: Number(res.changes ?? 0) };
  }
  rawExec(sql) {
    this.db.exec(sql);
  }
  async query(sql, params = []) {
    return this.withConnectionLock(() => this.rawQuery(sql, params));
  }
  async get(sql, params = []) {
    return this.withConnectionLock(() => this.rawGet(sql, params));
  }
  async run(sql, params = []) {
    return this.withConnectionLock(() => this.rawRun(sql, params));
  }
  async exec(sql) {
    return this.withConnectionLock(() => this.rawExec(sql));
  }
  async transaction(fn) {
    return this.withConnectionLock(async () => {
      let txActive = true;
      let savepointDepth = 0;
      const assertActive = () => {
        if (!txActive) {
          throw new Error("Transaction client cannot be used after the transaction has completed.");
        }
      };
      const txClient = {
        dialect: "sqlite",
        query: async (sql, params = []) => {
          assertActive();
          return this.rawQuery(sql, params);
        },
        get: async (sql, params = []) => {
          assertActive();
          return this.rawGet(sql, params);
        },
        run: async (sql, params = []) => {
          assertActive();
          return this.rawRun(sql, params);
        },
        exec: async (sql) => {
          assertActive();
          this.rawExec(sql);
        },
        transaction: async (nested) => {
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
            }
            throw err;
          }
        },
        close: async () => {
        }
      };
      this.rawExec("BEGIN IMMEDIATE");
      try {
        const result = await fn(txClient);
        this.rawExec("COMMIT");
        return result;
      } catch (err) {
        try {
          this.rawExec("ROLLBACK");
        } catch {
        }
        throw err;
      } finally {
        txActive = false;
      }
    });
  }
  async close() {
    await this.withConnectionLock(() => {
      if (!this.closed) {
        this.closed = true;
        this.db.close();
      }
    });
  }
};
var PostgresDbClient = class {
  constructor(connectionString, poolOverride) {
    this.dialect = "postgres";
    const rawMax = Number(process.env["PG_POOL_MAX"] || 10);
    const poolMax = Number.isFinite(rawMax) ? Math.min(Math.max(Math.round(rawMax), 2), 30) : 10;
    this.pool = poolOverride ?? new Pool({
      connectionString,
      max: poolMax,
      idleTimeoutMillis: 3e4,
      connectionTimeoutMillis: 1e4,
      maxUses: 7500,
      ssl: process.env["PGSSL"] === "disable" ? false : process.env["NODE_ENV"] === "production" ? { rejectUnauthorized: false } : false
    });
  }
  normalizeRow(row) {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = v instanceof Date ? v.toISOString() : v;
    }
    return out;
  }
  async query(sql, params = []) {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return res.rows.map((r) => this.normalizeRow(r));
  }
  async get(sql, params = []) {
    const rows = await this.query(sql, params);
    return rows[0];
  }
  async run(sql, params = []) {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return { changes: res.rowCount ?? 0 };
  }
  async exec(sql) {
    await this.pool.query(sql);
  }
  async transaction(fn) {
    const client = await this.pool.connect();
    const txClient = {
      dialect: "postgres",
      query: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return res.rows.map((r) => this.normalizeRow(r));
      },
      get: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        const first = res.rows[0];
        return first ? this.normalizeRow(first) : void 0;
      },
      run: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return { changes: res.rowCount ?? 0 };
      },
      exec: async (sql) => {
        await client.query(sql);
      },
      transaction: async (nested) => nested(txClient),
      close: async () => {
      }
    };
    try {
      await client.query("BEGIN");
      const result = await fn(txClient);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
  }
  async close() {
    await this.pool.end();
  }
};
var globalDb = globalThis;
async function runMigrations(db) {
  const dir = path2.resolve(
    process.cwd(),
    "migrations",
    db.dialect === "postgres" ? "postgres" : "sqlite"
  );
  if (!fs2.existsSync(dir)) return;
  const files = fs2.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  if (db.dialect === "postgres") {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`
    );
  } else {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')));`
    );
  }
  for (const file of files) {
    const existing = await db.get(
      "SELECT version FROM schema_migrations WHERE version = ?",
      [file]
    );
    if (existing) continue;
    const sql = fs2.readFileSync(path2.join(dir, file), "utf8");
    const needsForeignKeyOff = db.dialect === "sqlite" && sql.includes("-- @disable_foreign_keys");
    try {
      if (needsForeignKeyOff) {
        await db.exec("PRAGMA foreign_keys = OFF;");
      }
      await db.transaction(async (tx) => {
        await tx.exec(sql);
        if (needsForeignKeyOff) {
          const fkViolations = await tx.query("PRAGMA foreign_key_check;");
          if (fkViolations.length > 0) {
            throw new Error(
              `Foreign key integrity check failed after ${file}: ${JSON.stringify(fkViolations.slice(0, 5))}`
            );
          }
        }
        await tx.run("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
      });
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (needsForeignKeyOff) {
        await db.exec("PRAGMA foreign_keys = ON;").catch(() => {
        });
      }
    }
  }
  const defaults = [
    ["require_approval_for_all", "true"],
    ["require_approval_for_ai", "true"],
    ["auto_fetch_newsplus", "true"],
    ["auto_draft_top_articles", "false"],
    ["default_timezone", "Africa/Kigali"],
    ["target_linkedin_profile_url", "https://www.linkedin.com/in/musonijulius/"]
  ];
  for (const [key, value] of defaults) {
    const existing = await db.get(
      "SELECT key FROM app_settings WHERE key = ?",
      [key]
    );
    if (!existing) {
      await db.run("INSERT INTO app_settings (key, value) VALUES (?, ?)", [key, value]);
    }
  }
}
var POSTGRES_FATAL_PREFIX = "[DATABASE-FATAL] PostgreSQL is configured but initialization failed. SQLite fallback is disabled to protect production data.";
function sanitizeDbErrorMessage(err, connectionString) {
  const parts = [];
  if (err instanceof Error) {
    if (err.message) parts.push(err.message);
    const code = err.code;
    if (typeof code === "string" && code && !parts.some((p) => p.includes(code))) {
      parts.push(`code=${code}`);
    }
    const aggregate = err.errors;
    if (Array.isArray(aggregate)) {
      for (const sub of aggregate) {
        if (sub instanceof Error && sub.message) parts.push(sub.message);
        else if (sub) parts.push(String(sub));
      }
    }
  } else if (err !== void 0 && err !== null) {
    parts.push(String(err));
  }
  let msg = parts.filter(Boolean).join("; ") || "Unknown database error";
  if (connectionString) {
    const trimmed = connectionString.trim();
    if (trimmed) {
      msg = msg.split(trimmed).join("[REDACTED_DATABASE_URL]");
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.password) {
        msg = msg.split(parsed.password).join("[REDACTED]");
        try {
          const decoded = decodeURIComponent(parsed.password);
          if (decoded) msg = msg.split(decoded).join("[REDACTED]");
        } catch {
        }
      }
    } catch {
    }
  }
  msg = msg.replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, "$1[REDACTED]$3");
  msg = msg.replace(/(postgres(?:ql)?:\/\/)([^/\s@]+@)/gi, "$1[REDACTED]@");
  msg = msg.replace(/(password\s*=\s*)([^\s;&'"]+)/gi, "$1[REDACTED]");
  return msg;
}
async function getDb(factories) {
  if (globalDb.__newsplusDb) return globalDb.__newsplusDb;
  if (globalDb.__newsplusDbInit) return globalDb.__newsplusDbInit;
  const initPromise = (async () => {
    const pgUrl = process.env["DATABASE_URL"]?.trim();
    const runMigrate = factories?.runMigrationsFn ?? runMigrations;
    let client;
    if (pgUrl) {
      try {
        setActiveSqlitePath(void 0);
        client = factories?.createPostgresClient ? await factories.createPostgresClient(pgUrl) : new PostgresDbClient(pgUrl);
        await client.get("SELECT 1 AS ok");
        await runMigrate(client);
        globalDb.__newsplusDb = client;
        return client;
      } catch (err) {
        if (client) {
          await client.close().catch(() => {
          });
        }
        globalDb.__newsplusDb = void 0;
        globalDb.__newsplusDbInit = void 0;
        setActiveSqlitePath(void 0);
        const safeDetail = sanitizeDbErrorMessage(err, pgUrl);
        console.error(`${POSTGRES_FATAL_PREFIX} ${safeDetail}`);
        const fatalError = new Error(`${POSTGRES_FATAL_PREFIX} Cause: ${safeDetail}`, {
          cause: new Error(safeDetail)
        });
        const code = err instanceof Error ? err.code : void 0;
        if (typeof code === "string" && code) {
          fatalError.code = code;
        }
        throw fatalError;
      }
    }
    try {
      const configured = getConfiguredSqlitePath().value || "./data/newsplus_publisher.db";
      const resolvedSqlitePath = path2.resolve(process.cwd(), configured);
      client = factories?.openSqliteClient ? await factories.openSqliteClient(resolvedSqlitePath) : await SqliteDbClient.open(resolvedSqlitePath);
      setActiveSqlitePath(resolvedSqlitePath);
      await runMigrate(client);
      globalDb.__newsplusDb = client;
      return client;
    } catch (err) {
      if (client) {
        await client.close().catch(() => {
        });
      }
      globalDb.__newsplusDb = void 0;
      globalDb.__newsplusDbInit = void 0;
      setActiveSqlitePath(void 0);
      throw err;
    }
  })();
  globalDb.__newsplusDbInit = initPromise;
  return initPromise;
}

// server/migrate.ts
async function main() {
  const db = await getDb();
  console.log(`Migrations verified and applied successfully using ${db.dialect} dialect.`);
  await db.close();
}
main().catch((err) => {
  console.error("Migration failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
