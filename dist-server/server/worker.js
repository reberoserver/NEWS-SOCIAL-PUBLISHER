// server/worker.ts
import "dotenv/config";
import crypto8 from "node:crypto";
import os3 from "node:os";

// server/cache.ts
var CACHE_KEYS = {
  AUTO_PUBLISH_STATUS: "auto-publish:status",
  SETTINGS_PUBLIC: "settings:public",
  DASHBOARD_SUMMARY: "dashboard:summary",
  SYSTEM_HEALTH: "system:health"
};
function estimateBytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return 256;
  }
}
var AppCache = class {
  constructor(options = {}) {
    this.store = /* @__PURE__ */ new Map();
    this.hits = 0;
    this.misses = 0;
    this.expiredRemoved = 0;
    this.evictions = 0;
    this.lastCleanupAt = null;
    this.maxEntries = Math.max(10, options.maxEntries ?? 200);
    this.defaultTtlMs = Math.max(500, options.defaultTtlMs ?? 2e4);
  }
  get(key, nowMs = Date.now()) {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return void 0;
    }
    if (entry.expiresAt <= nowMs) {
      this.store.delete(key);
      this.expiredRemoved += 1;
      this.misses += 1;
      return void 0;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }
  set(key, value, ttlMs = this.defaultTtlMs, nowMs = Date.now()) {
    const effectiveTtl = Math.max(100, ttlMs);
    const bytes = estimateBytes(value);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      while (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === void 0) break;
        this.store.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.store.set(key, {
      value,
      expiresAt: nowMs + effectiveTtl,
      bytes
    });
  }
  del(key) {
    return this.store.delete(key);
  }
  invalidatePrefix(prefix) {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
  pruneExpired(nowMs = Date.now()) {
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.store.delete(key);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.expiredRemoved += removed;
    }
    this.lastCleanupAt = new Date(nowMs).toISOString();
    return removed;
  }
  clear() {
    this.store.clear();
  }
  resetStats() {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
    this.expiredRemoved = 0;
    this.evictions = 0;
    this.lastCleanupAt = null;
  }
  getStats(nowMs = Date.now()) {
    this.pruneExpired(nowMs);
    let estimatedBytes = 0;
    for (const entry of this.store.values()) {
      estimatedBytes += entry.bytes;
    }
    const totalRequests = this.hits + this.misses;
    const hitRate = totalRequests > 0 ? Math.round(this.hits / totalRequests * 1e3) / 10 : 0;
    return {
      entries: this.store.size,
      maxEntries: this.maxEntries,
      defaultTtlMs: this.defaultTtlMs,
      hits: this.hits,
      misses: this.misses,
      hitRate,
      expiredRemoved: this.expiredRemoved,
      evictions: this.evictions,
      estimatedBytes,
      lastCleanupAt: this.lastCleanupAt
    };
  }
};
var appCache = new AppCache({
  maxEntries: 200,
  defaultTtlMs: 2e4
});

// server/db.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { Pool } from "pg";

// server/runtimeConfig.ts
import crypto from "node:crypto";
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
function getKekFilePath() {
  return path.join(path.dirname(getBootstrapConfigPath()), ".kek");
}
function ensurePrivateDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 448 });
  }
}
function getKeyEncryptionKey() {
  const envKek = process.env["MASTER_ENCRYPTION_KEY"]?.trim();
  if (envKek) {
    return derive32ByteKey(envKek);
  }
  const kekPath = getKekFilePath();
  if (fs.existsSync(kekPath)) {
    const raw = fs.readFileSync(kekPath, "utf8").trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, "hex");
    }
    if (raw.length >= 16) {
      return derive32ByteKey(raw);
    }
  }
  const dir = path.dirname(kekPath);
  ensurePrivateDir(dir);
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(kekPath, `${generated.toString("hex")}
`, { mode: 384 });
  try {
    fs.chmodSync(kekPath, 384);
  } catch {
  }
  return generated;
}
function derive32ByteKey(raw) {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === 32) {
    return b64;
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest();
}
function encryptWithKey(plaintext, key, prefix = "v1") {
  if (!plaintext) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${prefix}:${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}
function decryptWithKey(ciphertext, key, expectedPrefix = "v1") {
  if (!ciphertext) return "";
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== expectedPrefix) {
    throw new Error("Invalid encrypted secret format");
  }
  const iv = Buffer.from(parts[1], "base64");
  const authTag = Buffer.from(parts[2], "base64");
  const data = Buffer.from(parts[3], "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString("utf8");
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
function isEnvPlaceholder(val, placeholders = []) {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || placeholders.includes(trimmed);
}
function setRuntimeOverride(key, entry) {
  const state = getState();
  if (!entry) {
    delete state.overrides[key];
  } else {
    state.overrides[key] = entry;
  }
}
function getRuntimeOverride(key) {
  return getState().overrides[key];
}
function clearAllRuntimeOverrides() {
  const state = getState();
  state.overrides = {};
  state.hydrated = false;
  state.activeSqlitePath = void 0;
  state.ephemeralEncKey = void 0;
  state.ephemeralSessionSecret = void 0;
}
function markRuntimeCacheHydrated(value) {
  getState().hydrated = value;
}
function isRuntimeCacheHydrated() {
  return getState().hydrated;
}
function setActiveSqlitePath(resolvedPath) {
  getState().activeSqlitePath = resolvedPath;
}
function getActiveSqlitePath() {
  return getState().activeSqlitePath;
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
function resolveSettingValue(key, placeholders = [], defaultValue = "") {
  if (key === "SQLITE_PATH") {
    return getConfiguredSqlitePath();
  }
  if (key === "TOKEN_ENCRYPTION_KEY") {
    const bootstrap = readBootstrapConfig();
    if (bootstrap.wrappedTokenEncryptionKey) {
      const kek = getKeyEncryptionKey();
      const plain = decryptWithKey(bootstrap.wrappedTokenEncryptionKey, kek, "kek1");
      return {
        value: plain,
        source: "admin",
        updatedAt: bootstrap.tokenKeyUpdatedAt ?? null,
        updatedBy: bootstrap.tokenKeyUpdatedBy ?? ""
      };
    }
    const envRaw2 = process.env["TOKEN_ENCRYPTION_KEY"]?.trim();
    if (envRaw2) {
      return { value: envRaw2, source: "env", updatedAt: null, updatedBy: "" };
    }
    return { value: "", source: "default", updatedAt: null, updatedBy: "" };
  }
  const override = getRuntimeOverride(key);
  if (override && override.value) {
    return override;
  }
  const envRaw = process.env[key]?.trim();
  if (!isEnvPlaceholder(envRaw, placeholders)) {
    return { value: envRaw, source: "env", updatedAt: null, updatedBy: "" };
  }
  return {
    value: defaultValue,
    source: defaultValue ? "default" : "unset",
    updatedAt: null,
    updatedBy: ""
  };
}
function getEffectiveAppUrl() {
  const res = resolveSettingValue("APP_URL", ["MY_APP_URL"]);
  if (res.value) {
    return res.value.replace(/\/+$/, "");
  }
  return `http://localhost:${process.env["PORT"] || "3000"}`;
}
function getEffectiveLinkedInCredentials() {
  return {
    clientId: resolveSettingValue("LINKEDIN_CLIENT_ID").value,
    clientSecret: resolveSettingValue("LINKEDIN_CLIENT_SECRET").value
  };
}
function getEffectiveLinkedInApiVersionRaw() {
  return resolveSettingValue("LINKEDIN_API_VERSION", [], "202611").value;
}
function getEffectiveMetaCredentials() {
  const rawVer = resolveSettingValue("META_GRAPH_API_VERSION", [], "v22.0").value || "v22.0";
  const normalizedVer = rawVer.startsWith("v") ? rawVer : `v${rawVer}`;
  return {
    appId: resolveSettingValue("FACEBOOK_APP_ID").value,
    appSecret: resolveSettingValue("FACEBOOK_APP_SECRET").value,
    graphVersion: normalizedVer
  };
}
function getEffectiveGoogleCredentials() {
  return {
    clientId: resolveSettingValue("GOOGLE_CLIENT_ID").value,
    clientSecret: resolveSettingValue("GOOGLE_CLIENT_SECRET").value
  };
}
function getEffectiveTikTokCredentials() {
  return {
    clientKey: resolveSettingValue("TIKTOK_CLIENT_KEY").value,
    clientSecret: resolveSettingValue("TIKTOK_CLIENT_SECRET").value
  };
}
function isYouTubeAppAudited() {
  const val = resolveSettingValue("YOUTUBE_APP_AUDITED", [], "false").value.toLowerCase();
  return val === "true" || val === "1" || val === "yes";
}
function isTikTokAppAudited() {
  const val = resolveSettingValue("TIKTOK_APP_AUDITED", [], "false").value.toLowerCase();
  return val === "true" || val === "1" || val === "yes";
}
function getEffectiveSessionSecret() {
  const res = resolveSettingValue("SESSION_SECRET");
  if (res.value && res.value.length >= 16) return res.value;
  const state = getState();
  if (!state.ephemeralSessionSecret) {
    state.ephemeralSessionSecret = crypto.randomBytes(32).toString("hex");
  }
  return state.ephemeralSessionSecret;
}
function getEffectiveEncryptionKeyBuffer() {
  const res = resolveSettingValue("TOKEN_ENCRYPTION_KEY");
  if (res.value) {
    return derive32ByteKey(res.value);
  }
  const state = getState();
  if (!state.ephemeralEncKey) {
    state.ephemeralEncKey = crypto.scryptSync(
      getEffectiveSessionSecret(),
      "newsplus-social-publisher-token-salt",
      32
    );
  }
  return state.ephemeralEncKey;
}
function getEffectiveNewsPlusBaseUrl() {
  const val = resolveSettingValue("NEWSPLUS_API_BASE", [], "https://newsplus.ink").value;
  return (val || "https://newsplus.ink").replace(/\/+$/, "");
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
async function closeDb() {
  if (globalDb.__newsplusDb) {
    await globalDb.__newsplusDb.close();
    globalDb.__newsplusDb = void 0;
  }
  globalDb.__newsplusDbInit = void 0;
  setActiveSqlitePath(void 0);
}
async function runSafeDbMaintenance(db) {
  if (db.dialect === "postgres") {
    const maintained = [];
    const tables = [
      "posts",
      "news_articles",
      "publishing_history",
      "auto_publish_slots",
      "sessions",
      "oauth_states"
    ];
    for (const table of tables) {
      try {
        await db.exec(`VACUUM (ANALYZE) ${table};`);
        maintained.push(table);
      } catch {
        try {
          await db.exec(`ANALYZE ${table};`);
          maintained.push(`${table}(analyze)`);
        } catch {
        }
      }
    }
    return {
      executed: maintained.length > 0,
      detail: maintained.length > 0 ? `PostgreSQL VACUUM (ANALYZE) completed on: ${maintained.join(", ")}` : "PostgreSQL maintenance skipped (insufficient privileges or busy lock)."
    };
  }
  try {
    await db.exec("PRAGMA wal_checkpoint(TRUNCATE); ANALYZE; PRAGMA optimize;");
    return {
      executed: true,
      detail: "SQLite WAL checkpoint, ANALYZE, and PRAGMA optimize completed."
    };
  } catch (err) {
    return {
      executed: false,
      detail: err instanceof Error ? err.message : "SQLite maintenance skipped."
    };
  }
}

// server/housekeeping.ts
import crypto7 from "node:crypto";
import os2 from "node:os";

// shared/platforms.ts
var PLATFORM_SPECS = {
  linkedin: {
    id: "linkedin",
    label: "LinkedIn",
    shortLabel: "LI",
    accentHex: "#0A66C2",
    badgeTextClass: "text-[#60a5fa]",
    maxCaptionLength: 3e3,
    maxTitleLength: 200,
    maxHashtags: 10,
    recommendedHashtags: 4,
    mediaLimits: {
      supportsTextOnly: true,
      supportsLinks: true,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: false,
      requiresVideo: false,
      maxImages: 20,
      maxImageSizeMb: 8,
      maxVideoSizeMb: 200,
      maxVideoDurationSec: 600,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/gif"],
      acceptedVideoMimes: ["video/mp4"]
    },
    oauthCallbackPath: "/auth/callback",
    officialApiName: "LinkedIn REST Posts & Media API (/rest/posts)",
    requiredScopes: ["openid", "profile", "email", "w_member_social"],
    appReviewNotes: "Self-serve via Share on LinkedIn + Sign In with LinkedIn OpenID Connect. Company page posting (w_organization_social) requires Community Management API review.",
    publishingRestrictions: [
      "Commentary max 3,000 characters; 1\u201320 images or 1 native video per post.",
      "Personal OAuth tokens expire after 60 days; refresh or reconnect cleanly."
    ],
    developerPortalUrl: "https://www.linkedin.com/developers/apps"
  },
  facebook: {
    id: "facebook",
    label: "Facebook Pages",
    shortLabel: "FB",
    accentHex: "#1877F2",
    badgeTextClass: "text-[#38bdf8]",
    maxCaptionLength: 63206,
    maxTitleLength: 255,
    maxHashtags: 15,
    recommendedHashtags: 3,
    mediaLimits: {
      supportsTextOnly: true,
      supportsLinks: true,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: false,
      requiresVideo: false,
      maxImages: 10,
      maxImageSizeMb: 10,
      maxVideoSizeMb: 250,
      maxVideoDurationSec: 14400,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/gif"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"]
    },
    oauthCallbackPath: "/auth/callback/facebook",
    officialApiName: "Meta Graph API (/{page-id}/feed, /photos, /videos)",
    requiredScopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts"],
    appReviewNotes: "Requires Meta App Review & Business Verification for pages_manage_posts and pages_read_engagement before non-admin/public Page publishing in Live mode.",
    publishingRestrictions: [
      "Publishes to managed Facebook Pages using Page Access Tokens from /me/accounts (personal user profile feed API is deprecated).",
      "Link + photo/video cannot be combined as separate OG attachment cards in a single /photos call; URLs in message stay clickable."
    ],
    developerPortalUrl: "https://developers.facebook.com/apps/"
  },
  instagram: {
    id: "instagram",
    label: "Instagram",
    shortLabel: "IG",
    accentHex: "#E4405F",
    badgeTextClass: "text-[#f472b6]",
    maxCaptionLength: 2200,
    maxTitleLength: 100,
    maxHashtags: 30,
    recommendedHashtags: 8,
    mediaLimits: {
      supportsTextOnly: false,
      supportsLinks: false,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: true,
      requiresVideo: false,
      maxImages: 10,
      maxImageSizeMb: 8,
      maxVideoSizeMb: 200,
      maxVideoDurationSec: 900,
      acceptedImageMimes: ["image/jpeg"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime"]
    },
    oauthCallbackPath: "/auth/callback/instagram",
    officialApiName: "Instagram Graph API (/{ig-user-id}/media & /media_publish)",
    requiredScopes: [
      "instagram_basic",
      "instagram_content_publish",
      "pages_show_list",
      "pages_read_engagement"
    ],
    appReviewNotes: "Requires an Instagram Professional (Business or Creator) account linked to a Facebook Page, plus Meta App Review & Live Mode for instagram_content_publish.",
    publishingRestrictions: [
      "Text-only posts are NOT permitted by Instagram Graph API; requires at least 1 JPEG image (image/jpeg only, public HTTPS URL), carousel (2\u201310 JPEGs), or Reels video (MP4/MOV).",
      "Captions do not render clickable external hyperlinks (2,200 chars max, up to 30 hashtags). Rate limit: 50\u2013100 API-published posts per 24h."
    ],
    developerPortalUrl: "https://developers.facebook.com/docs/instagram-platform"
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    shortLabel: "YT",
    accentHex: "#FF0000",
    badgeTextClass: "text-[#f87171]",
    maxCaptionLength: 5e3,
    maxTitleLength: 100,
    maxHashtags: 15,
    recommendedHashtags: 5,
    mediaLimits: {
      supportsTextOnly: false,
      supportsLinks: true,
      supportsImages: false,
      supportsVideo: true,
      requiresMedia: true,
      requiresVideo: true,
      maxImages: 0,
      maxImageSizeMb: 2,
      maxVideoSizeMb: 250,
      maxVideoDurationSec: 43200,
      acceptedImageMimes: [],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"]
    },
    oauthCallbackPath: "/auth/callback/youtube",
    officialApiName: "YouTube Data API v3 Resumable Upload (videos.insert)",
    requiredScopes: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/userinfo.profile"
    ],
    appReviewNotes: "Requires Google Cloud OAuth verification (sensitive/restricted scope review) and YouTube API Services Compliance Audit; unverified apps lock uploads to PRIVATE visibility.",
    publishingRestrictions: [
      "Requires a video file attachment (MP4, MOV, or WebM) plus a Video Title (max 100 chars).",
      "Daily quota cost: videos.insert consumes ~1,600 of default 10,000 quota units/day (~6 uploads/day without quota increase)."
    ],
    developerPortalUrl: "https://console.cloud.google.com/apis/library/youtube.googleapis.com"
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    shortLabel: "TT",
    accentHex: "#25F4EE",
    badgeTextClass: "text-[#2dd4bf]",
    maxCaptionLength: 2200,
    maxTitleLength: 90,
    maxHashtags: 15,
    recommendedHashtags: 5,
    mediaLimits: {
      supportsTextOnly: false,
      supportsLinks: false,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: true,
      requiresVideo: false,
      maxImages: 35,
      maxImageSizeMb: 10,
      maxVideoSizeMb: 250,
      maxVideoDurationSec: 600,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/webp"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"]
    },
    oauthCallbackPath: "/auth/callback/tiktok",
    officialApiName: "TikTok Content Posting API v2 (/v2/post/publish/video/init)",
    requiredScopes: ["user.info.basic", "video.upload", "video.publish"],
    appReviewNotes: "Requires TikTok Login Kit + Content Posting API App Review & Audit. Unaudited apps are strictly restricted to SELF_ONLY (Private) posts.",
    publishingRestrictions: [
      "Requires a video file (direct chunked FILE_UPLOAD) or photo carousel with publicly accessible HTTPS image URLs.",
      "Must query creator_info before posting; commercial disclosure & duet/comment/stitch settings apply per Creator guidelines."
    ],
    developerPortalUrl: "https://developers.tiktok.com/apps/"
  }
};
function isValidSocialPlatform(value) {
  return value === "linkedin" || value === "facebook" || value === "instagram" || value === "youtube" || value === "tiktok";
}
function getPlatformSpec(platform) {
  return PLATFORM_SPECS[platform];
}

// src/utils/timezone.ts
var KIGALI_TIMEZONE = "Africa/Kigali";
function generateIntervalScheduleTimes(intervalMinutes = 20) {
  const safeInterval = Math.min(Math.max(Math.floor(intervalMinutes || 20), 10), 1440);
  const times = [];
  for (let mins = 0; mins < 24 * 60; mins += safeInterval) {
    const hh = String(Math.floor(mins / 60)).padStart(2, "0");
    const mm = String(mins % 60).padStart(2, "0");
    times.push(`${hh}:${mm}`);
  }
  return times;
}
var DEFAULT_AUTO_SCHEDULE_TIMES = generateIntervalScheduleTimes(20);
var kigaliPartsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: KIGALI_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false
});
var kigaliDisplayFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: KIGALI_TIMEZONE,
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false
});
function isValidTimeZone(timeZone) {
  if (!timeZone || typeof timeZone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timeZone.trim() }).format(/* @__PURE__ */ new Date());
    return true;
  } catch {
    return false;
  }
}
function getZonedFormatter(timeZone) {
  if (timeZone === KIGALI_TIMEZONE) return kigaliPartsFormatter;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}
function getZonedDateAndTimeParts(iso, timeZone = KIGALI_TIMEZONE) {
  const dateObj = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(dateObj.getTime())) {
    return { date: "", time: "" };
  }
  const tz = isValidTimeZone(timeZone) ? timeZone : KIGALI_TIMEZONE;
  const parts = getZonedFormatter(tz).formatToParts(dateObj);
  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const hour = map["hour"] === "24" ? "00" : map["hour"] || "00";
  return {
    date: `${map["year"]}-${map["month"]}-${map["day"]}`,
    time: `${hour}:${map["minute"]}`
  };
}
function zonedLocalToUtcIso(dateStr, timeStr, timeZone = KIGALI_TIMEZONE) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    throw new Error("Invalid date (YYYY-MM-DD) or time (HH:MM) format");
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new Error("Date or time values out of range");
  }
  const checkCal = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (checkCal.getUTCFullYear() !== year || checkCal.getUTCMonth() !== month - 1 || checkCal.getUTCDate() !== day) {
    throw new Error("Calendar date does not exist");
  }
  const tz = timeZone.trim();
  if (!isValidTimeZone(tz)) {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }
  if (tz === KIGALI_TIMEZONE) {
    const utcMs = Date.UTC(year, month - 1, day, hour - 2, minute, 0, 0);
    return new Date(utcMs).toISOString();
  }
  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const formatter = getZonedFormatter(tz);
  let guessMs = targetWallMs;
  for (let i = 0; i < 4; i++) {
    const parts = formatter.formatToParts(new Date(guessMs));
    const map = {};
    for (const part of parts) {
      if (part.type !== "literal") map[part.type] = part.value;
    }
    const rHour = map["hour"] === "24" ? 0 : Number(map["hour"]);
    const renderedMs = Date.UTC(
      Number(map["year"]),
      Number(map["month"]) - 1,
      Number(map["day"]),
      rHour,
      Number(map["minute"]),
      0,
      0
    );
    const diff = targetWallMs - renderedMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs).toISOString();
}
function addDaysToDateStr(dateStr, deltaDays) {
  const base = /* @__PURE__ */ new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(base.getTime())) {
    throw new Error("Invalid date string");
  }
  const shifted = new Date(base.getTime() + deltaDays * 864e5);
  return shifted.toISOString().slice(0, 10);
}

// server/publisher.ts
import crypto6 from "node:crypto";
import fs3 from "node:fs";
import os from "node:os";
import path3 from "node:path";

// server/oauthHelpers.ts
import crypto3 from "node:crypto";

// server/security.ts
import crypto2 from "node:crypto";
function getSessionSecret() {
  return getEffectiveSessionSecret();
}
function encryptSecret(plaintext) {
  return encryptWithKey(plaintext, getEffectiveEncryptionKeyBuffer(), "v1");
}
function decryptSecret(ciphertext) {
  return decryptWithKey(ciphertext, getEffectiveEncryptionKeyBuffer(), "v1");
}
function getAppUrl() {
  return getEffectiveAppUrl();
}
function isPrivateOrLoopbackIp(hostname) {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "0.0.0.0" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  if (/^10\./.test(lower)) return true;
  if (/^192\.168\./.test(lower)) return true;
  if (/^169\.254\./.test(lower)) return true;
  const match172 = /^172\.(\d+)\./.exec(lower);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}
function validateExternalHttpUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only HTTP/HTTPS URLs are allowed");
  }
  if (isPrivateOrLoopbackIp(parsed.hostname)) {
    throw new Error("Private or loopback addresses are blocked");
  }
  return parsed;
}
async function recordAuditLog(entry) {
  try {
    const db = await getDb();
    await db.run(
      `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto2.randomUUID(),
        entry.actorId ?? "",
        entry.actorEmail ?? "",
        entry.action,
        entry.resourceType ?? "",
        entry.resourceId ?? "",
        entry.details ?? "",
        entry.ipAddress ?? ""
      ]
    );
  } catch (err) {
    console.error("Failed to record audit log:", err);
  }
}

// server/oauthHelpers.ts
var STATE_TTL_MS = 10 * 60 * 1e3;
function getLinkedInRedirectUri() {
  return `${getAppUrl()}/auth/callback`;
}
function getPlatformRedirectUri(platform) {
  const spec = getPlatformSpec(platform);
  return `${getAppUrl()}${spec.oauthCallbackPath}`;
}
function buildSignedMediaUrl(filename, ttlSec = 900) {
  const exp = Math.floor(Date.now() / 1e3) + Math.max(ttlSec, 60);
  const sig = crypto3.createHmac("sha256", getSessionSecret()).update(`${filename}:${exp}`, "utf8").digest("hex");
  return `${getAppUrl()}/api/media/public/${encodeURIComponent(filename)}?exp=${exp}&sig=${sig}`;
}

// server/platforms/types.ts
var PlatformApiError = class extends Error {
  constructor(platform, message, statusCode, options = {}) {
    super(message);
    this.platform = platform;
    this.statusCode = statusCode;
    this.isTokenExpired = options.isTokenExpired ?? statusCode === 401;
    this.isPermanent = options.isPermanent ?? (statusCode === 400 || statusCode === 401 || statusCode === 403 || statusCode === 422 || statusCode === 426);
    this.isUncertain = options.isUncertain ?? statusCode >= 500;
    this.retryAfterSec = options.retryAfterSec;
  }
};

// server/platforms/facebook.ts
var FACEBOOK_OAUTH_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts"
];
function classifyMetaError(status, body, fallback) {
  const code = body.error?.code;
  const msg = body.error?.message ? `${body.error.message} (${status})` : fallback;
  const isTokenExpired = status === 401 || code === 190;
  return new PlatformApiError("facebook", msg, status, {
    isTokenExpired,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500
  });
}
async function exchangeMetaCodeForLongLivedUserToken(code, redirectUri) {
  const { appId, appSecret, graphVersion } = getEffectiveMetaCredentials();
  if (!appId || !appSecret) {
    throw new Error("FACEBOOK_APP_ID and FACEBOOK_APP_SECRET are not configured.");
  }
  const shortUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  shortUrl.searchParams.set("client_id", appId);
  shortUrl.searchParams.set("client_secret", appSecret);
  shortUrl.searchParams.set("redirect_uri", redirectUri);
  shortUrl.searchParams.set("code", code);
  const shortResp = await fetch(shortUrl.toString(), { signal: AbortSignal.timeout(15e3) });
  const shortData = await shortResp.json();
  if (!shortResp.ok || !shortData.access_token) {
    throw classifyMetaError(
      shortResp.status,
      shortData,
      `Facebook token exchange failed (${shortResp.status})`
    );
  }
  const longUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  longUrl.searchParams.set("grant_type", "fb_exchange_token");
  longUrl.searchParams.set("client_id", appId);
  longUrl.searchParams.set("client_secret", appSecret);
  longUrl.searchParams.set("fb_exchange_token", shortData.access_token);
  const longResp = await fetch(longUrl.toString(), { signal: AbortSignal.timeout(15e3) });
  if (!longResp.ok) {
    return shortData.access_token;
  }
  const longData = await longResp.json();
  return longData.access_token || shortData.access_token;
}
var facebookAdapter = {
  platform: "facebook",
  isConfigured() {
    const { appId, appSecret } = getEffectiveMetaCredentials();
    return Boolean(appId && appSecret);
  },
  buildAuthorizeUrl({ state }) {
    const { appId, graphVersion } = getEffectiveMetaCredentials();
    if (!appId) {
      throw new Error("FACEBOOK_APP_ID is not configured on the server.");
    }
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: getPlatformRedirectUri("facebook"),
      state,
      scope: FACEBOOK_OAUTH_SCOPES.join(","),
      response_type: "code"
    });
    return `https://www.facebook.com/${graphVersion}/dialog/oauth?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const resolvedRedirect = redirectUri || getPlatformRedirectUri("facebook");
    const userAccessToken = await exchangeMetaCodeForLongLivedUserToken(code, resolvedRedirect);
    const pagesUrl = new URL(`https://graph.facebook.com/${graphVersion}/me/accounts`);
    pagesUrl.searchParams.set(
      "fields",
      "id,name,category,link,picture{url},access_token"
    );
    pagesUrl.searchParams.set("limit", "100");
    pagesUrl.searchParams.set("access_token", userAccessToken);
    const allRawPages = [];
    let nextUrl = pagesUrl.toString();
    for (let pageIndex = 0; pageIndex < 5 && nextUrl; pageIndex++) {
      const pagesResp = await fetch(nextUrl, { signal: AbortSignal.timeout(15e3) });
      const pagesBody = await pagesResp.json();
      if (!pagesResp.ok) {
        throw classifyMetaError(
          pagesResp.status,
          pagesBody,
          `Failed to fetch managed Facebook Pages (${pagesResp.status})`
        );
      }
      if (Array.isArray(pagesBody.data)) {
        allRawPages.push(...pagesBody.data);
      }
      nextUrl = pagesBody.paging?.next;
    }
    const pages = allRawPages.filter((p) => p.id && p.access_token);
    if (pages.length === 0) {
      throw new Error(
        "No managed Facebook Pages found on this Meta account. Ensure you administer a Facebook Page and granted pages_show_list + pages_manage_posts."
      );
    }
    return pages.map(
      (page) => ({
        platform: "facebook",
        accountType: "page",
        platformAccountId: page.id,
        profileUrl: page.link || `https://www.facebook.com/${page.id}`,
        displayName: page.name || `Facebook Page ${page.id}`,
        email: "",
        avatarUrl: page.picture?.data?.url || "",
        accessToken: page.access_token,
        refreshToken: "",
        // Long-lived Page access tokens retrieved with a long-lived user token do not expire unless revoked
        expiresInSec: null,
        scopes: FACEBOOK_OAUTH_SCOPES.join(" "),
        metadata: {
          pageId: page.id,
          category: page.category || "",
          graphVersion
        }
      })
    );
  },
  async testConnection({ accessToken, platformAccountId, metadata }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const ver = String(metadata["graphVersion"] || graphVersion);
    const url = new URL(`https://graph.facebook.com/${ver}/${encodeURIComponent(platformAccountId)}`);
    url.searchParams.set("fields", "id,name,link");
    url.searchParams.set("access_token", accessToken);
    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12e3) });
    const body = await resp.json();
    if (!resp.ok || !body.id) {
      throw classifyMetaError(
        resp.status,
        body,
        `Facebook Page probe failed (${resp.status})`
      );
    }
    return {
      reachable: true,
      displayName: body.name || platformAccountId,
      accountIdentifier: body.id,
      message: `Verified Meta Page token for ${body.name || body.id} (Graph ${ver}).`,
      details: {
        pageId: body.id,
        pageName: body.name || "",
        graphVersion: ver
      }
    };
  },
  async publish(input) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const pageId = String(input.account.metadata["pageId"] || input.account.platformAccountId);
    const videos = input.media.filter((m) => m.kind === "video" && m.buffer);
    const images = input.media.filter((m) => m.kind === "image");
    const postType = input.platformConfig.facebookPostType;
    if (postType === "video" && videos.length === 0) {
      throw new PlatformApiError(
        "facebook",
        "Facebook video post mode requires a video file attachment.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    if (postType === "photo" && images.length === 0) {
      throw new PlatformApiError(
        "facebook",
        "Facebook photo post mode requires at least one image attachment.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    for (const img of images) {
      if (!img.buffer) {
        const pullUrl = img.publicFetchUrl || img.url;
        try {
          validateExternalHttpUrl(pullUrl);
        } catch (err) {
          throw new PlatformApiError(
            "facebook",
            `Facebook remote photo URL must be publicly reachable (${err instanceof Error ? err.message : "invalid URL"}).`,
            400,
            { isPermanent: true, isUncertain: false }
          );
        }
      }
    }
    if (videos.length > 0 && videos[0]?.buffer) {
      const form = new FormData();
      form.append("access_token", input.accessToken);
      form.append("description", input.formattedText);
      if (input.title) form.append("title", input.title.slice(0, 255));
      form.append(
        "source",
        new Blob([new Uint8Array(videos[0].buffer)], {
          type: videos[0].mimeType || "video/mp4"
        }),
        videos[0].fileName || "video.mp4"
      );
      const resp2 = await fetch(
        `https://graph-video.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/videos`,
        {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(12e4)
        }
      );
      const body2 = await resp2.json();
      if (!resp2.ok || !body2.id) {
        throw classifyMetaError(resp2.status, body2, `Facebook video upload failed (${resp2.status})`);
      }
      return {
        platformPostId: body2.id,
        platformUrl: `https://www.facebook.com/${pageId}/videos/${body2.id}`
      };
    }
    if (images.length === 1) {
      const img = images[0];
      let resp2;
      if (img.buffer) {
        const form = new FormData();
        form.append("access_token", input.accessToken);
        form.append("caption", input.formattedText);
        form.append("published", "true");
        form.append(
          "source",
          new Blob([new Uint8Array(img.buffer)], { type: img.mimeType || "image/jpeg" }),
          img.fileName || "image.jpg"
        );
        resp2 = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
          { method: "POST", body: form, signal: AbortSignal.timeout(45e3) }
        );
      } else {
        const form = new URLSearchParams({
          access_token: input.accessToken,
          caption: input.formattedText,
          url: img.publicFetchUrl || img.url,
          published: "true"
        });
        resp2 = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
          { method: "POST", body: form, signal: AbortSignal.timeout(45e3) }
        );
      }
      const body2 = await resp2.json();
      if (!resp2.ok || !body2.post_id && !body2.id) {
        throw classifyMetaError(resp2.status, body2, `Facebook photo publish failed (${resp2.status})`);
      }
      const postId = body2.post_id || body2.id;
      return {
        platformPostId: postId,
        platformUrl: `https://www.facebook.com/${postId.replace("_", "/posts/")}`
      };
    }
    if (images.length > 1) {
      const attachedMedia = [];
      for (const img of images.slice(0, 10)) {
        let upResp;
        if (img.buffer) {
          const form = new FormData();
          form.append("access_token", input.accessToken);
          form.append("published", "false");
          form.append(
            "source",
            new Blob([new Uint8Array(img.buffer)], { type: img.mimeType || "image/jpeg" }),
            img.fileName || "image.jpg"
          );
          upResp = await fetch(
            `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
            { method: "POST", body: form, signal: AbortSignal.timeout(45e3) }
          );
        } else {
          upResp = await fetch(
            `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
            {
              method: "POST",
              body: new URLSearchParams({
                access_token: input.accessToken,
                published: "false",
                url: img.publicFetchUrl || img.url
              }),
              signal: AbortSignal.timeout(45e3)
            }
          );
        }
        const upBody = await upResp.json();
        if (!upResp.ok || !upBody.id) {
          throw classifyMetaError(
            upResp.status,
            upBody,
            `Facebook multi-photo upload failed (${upResp.status})`
          );
        }
        attachedMedia.push({ media_fbid: upBody.id });
      }
      const feedParams = new URLSearchParams({
        access_token: input.accessToken,
        message: input.formattedText
      });
      attachedMedia.forEach((m, idx) => {
        feedParams.set(`attached_media[${idx}]`, JSON.stringify(m));
      });
      const feedResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/feed`,
        { method: "POST", body: feedParams, signal: AbortSignal.timeout(3e4) }
      );
      const feedBody = await feedResp.json();
      if (!feedResp.ok || !feedBody.id) {
        throw classifyMetaError(feedResp.status, feedBody, `Facebook feed publish failed (${feedResp.status})`);
      }
      return {
        platformPostId: feedBody.id,
        platformUrl: `https://www.facebook.com/${feedBody.id.replace("_", "/posts/")}`
      };
    }
    const params = new URLSearchParams({
      access_token: input.accessToken,
      message: input.formattedText
    });
    if (input.articleUrl && input.platformConfig.facebookPostType !== "text") {
      params.set("link", input.articleUrl);
    }
    const resp = await fetch(
      `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/feed`,
      { method: "POST", body: params, signal: AbortSignal.timeout(3e4) }
    );
    const body = await resp.json();
    if (!resp.ok || !body.id) {
      throw classifyMetaError(resp.status, body, `Facebook feed publish failed (${resp.status})`);
    }
    return {
      platformPostId: body.id,
      platformUrl: `https://www.facebook.com/${body.id.replace("_", "/posts/")}`
    };
  }
};

// server/platforms/instagram.ts
var INSTAGRAM_OAUTH_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement"
];
function classifyInstagramError(status, body, fallback) {
  const code = body.error?.code;
  const msg = body.error?.message ? `${body.error.message} (${status})` : fallback;
  return new PlatformApiError("instagram", msg, status, {
    isTokenExpired: status === 401 || code === 190,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500
  });
}
function assertInstagramJpeg(img) {
  const mime = (img.mimeType || "").toLowerCase();
  const target = (img.fileName || img.url || "").toLowerCase();
  if (mime && mime !== "image/jpeg" && mime !== "image/jpg") {
    throw new PlatformApiError(
      "instagram",
      `Instagram Content Publishing API only supports JPEG images (received "${img.mimeType}"). Convert the image to .jpg/.jpeg before publishing.`,
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
  if (!mime && /\.(png|gif|webp|bmp|svg)(?:$|\?)/i.test(target)) {
    throw new PlatformApiError(
      "instagram",
      "Instagram Content Publishing API only supports JPEG (.jpg/.jpeg) image URLs.",
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
}
function assertPublicHttpsMediaUrl(url, label) {
  let parsed;
  try {
    parsed = validateExternalHttpUrl(url);
  } catch (err) {
    throw new PlatformApiError(
      "instagram",
      `Instagram ${label} must be hosted on a publicly reachable HTTPS APP_URL (rejected "${url}": ${err instanceof Error ? err.message : "invalid URL"}).`,
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
  if (parsed.protocol !== "https:") {
    throw new PlatformApiError(
      "instagram",
      `Instagram ${label} requires an https:// URL (got ${parsed.protocol}). Configure a public HTTPS APP_URL.`,
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
}
async function pollInstagramContainerStatus(graphVersion, containerId, accessToken) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const statusUrl = new URL(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(containerId)}`);
    statusUrl.searchParams.set("fields", "status_code,status");
    statusUrl.searchParams.set("access_token", accessToken);
    const resp = await fetch(statusUrl.toString(), { signal: AbortSignal.timeout(12e3) });
    if (!resp.ok) break;
    const data = await resp.json();
    if (data.status_code === "FINISHED" || data.status_code === "PUBLISHED") {
      return;
    }
    if (data.status_code === "ERROR" || data.status_code === "EXPIRED") {
      throw new PlatformApiError(
        "instagram",
        `Instagram media container processing failed (${data.status || data.status_code})`,
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
var instagramAdapter = {
  platform: "instagram",
  isConfigured() {
    const { appId, appSecret } = getEffectiveMetaCredentials();
    return Boolean(appId && appSecret);
  },
  buildAuthorizeUrl({ state }) {
    const { appId, graphVersion } = getEffectiveMetaCredentials();
    if (!appId) {
      throw new Error("FACEBOOK_APP_ID is not configured on the server.");
    }
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: getPlatformRedirectUri("instagram"),
      state,
      scope: INSTAGRAM_OAUTH_SCOPES.join(","),
      response_type: "code"
    });
    return `https://www.facebook.com/${graphVersion}/dialog/oauth?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { appId, appSecret, graphVersion } = getEffectiveMetaCredentials();
    if (!appId || !appSecret) {
      throw new Error("FACEBOOK_APP_ID and FACEBOOK_APP_SECRET are required for Instagram Graph API.");
    }
    const tokenUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", appId);
    tokenUrl.searchParams.set("client_secret", appSecret);
    tokenUrl.searchParams.set("redirect_uri", redirectUri || getPlatformRedirectUri("instagram"));
    tokenUrl.searchParams.set("code", code);
    const tokenResp = await fetch(tokenUrl.toString(), { signal: AbortSignal.timeout(15e3) });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      throw classifyInstagramError(
        tokenResp.status,
        tokenData,
        `Instagram OAuth exchange failed (${tokenResp.status})`
      );
    }
    const longUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
    longUrl.searchParams.set("grant_type", "fb_exchange_token");
    longUrl.searchParams.set("client_id", appId);
    longUrl.searchParams.set("client_secret", appSecret);
    longUrl.searchParams.set("fb_exchange_token", tokenData.access_token);
    const longResp = await fetch(longUrl.toString(), { signal: AbortSignal.timeout(15e3) }).catch(() => null);
    const longUserToken = longResp && longResp.ok ? (await longResp.json()).access_token || tokenData.access_token : tokenData.access_token;
    const accountsUrl = new URL(`https://graph.facebook.com/${graphVersion}/me/accounts`);
    accountsUrl.searchParams.set(
      "fields",
      "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}"
    );
    accountsUrl.searchParams.set("limit", "100");
    accountsUrl.searchParams.set("access_token", longUserToken);
    const found = [];
    const seenIgIds = /* @__PURE__ */ new Set();
    let nextUrl = accountsUrl.toString();
    for (let pageIndex = 0; pageIndex < 5 && nextUrl; pageIndex++) {
      const pagesResp = await fetch(nextUrl, { signal: AbortSignal.timeout(15e3) });
      const pagesData = await pagesResp.json();
      if (!pagesResp.ok) {
        throw classifyInstagramError(
          pagesResp.status,
          pagesData,
          `Failed to query Instagram Professional accounts (${pagesResp.status})`
        );
      }
      for (const page of pagesData.data || []) {
        const ig = page.instagram_business_account;
        if (!ig?.id || !page.access_token || seenIgIds.has(ig.id)) continue;
        seenIgIds.add(ig.id);
        found.push({
          platform: "instagram",
          accountType: "business",
          platformAccountId: ig.id,
          profileUrl: ig.username ? `https://www.instagram.com/${ig.username}/` : "https://www.instagram.com/",
          displayName: ig.name || (ig.username ? `@${ig.username}` : `Instagram ${ig.id}`),
          email: "",
          avatarUrl: ig.profile_picture_url || "",
          accessToken: page.access_token,
          refreshToken: "",
          expiresInSec: null,
          scopes: INSTAGRAM_OAUTH_SCOPES.join(" "),
          metadata: {
            igUserId: ig.id,
            username: ig.username || "",
            linkedPageId: page.id,
            linkedPageName: page.name || "",
            accountCategory: "professional",
            graphVersion
          }
        });
      }
      nextUrl = pagesData.paging?.next;
    }
    if (found.length === 0) {
      throw new Error(
        "No Instagram Business/Creator Professional account linked to a managed Facebook Page was found. Convert your Instagram account to Professional and link it to your Facebook Page."
      );
    }
    return found;
  },
  async testConnection({ accessToken, platformAccountId, metadata }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const ver = String(metadata["graphVersion"] || graphVersion);
    const url = new URL(`https://graph.facebook.com/${ver}/${encodeURIComponent(platformAccountId)}`);
    url.searchParams.set("fields", "id,username,name");
    url.searchParams.set("access_token", accessToken);
    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12e3) });
    const body = await resp.json();
    if (!resp.ok || !body.id) {
      throw classifyInstagramError(resp.status, body, `Instagram Graph probe failed (${resp.status})`);
    }
    return {
      reachable: true,
      displayName: body.name || body.username || body.id,
      accountIdentifier: body.username || body.id,
      message: `Verified Instagram Professional account @${body.username || body.id} (Graph ${ver}).`,
      details: {
        igUserId: body.id,
        username: body.username || "",
        graphVersion: ver
      }
    };
  },
  async publish(input) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const igUserId = String(input.account.metadata["igUserId"] || input.account.platformAccountId);
    const videos = input.media.filter((m) => m.kind === "video");
    const images = input.media.filter((m) => m.kind === "image");
    if (videos.length === 0 && images.length === 0) {
      throw new PlatformApiError(
        "instagram",
        "Instagram Graph API requires at least one image or Reels video.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    let creationId = "";
    if (videos.length > 0 && videos[0]) {
      const video = videos[0];
      const initParams = new URLSearchParams({
        access_token: input.accessToken,
        media_type: "REELS",
        caption: input.formattedText,
        share_to_feed: String(input.platformConfig.instagramShareToFeed ?? true)
      });
      if (video.buffer) {
        initParams.set("upload_type", "resumable");
      } else {
        const videoUrl = video.publicFetchUrl || video.url;
        assertPublicHttpsMediaUrl(videoUrl, "video_url");
        initParams.set("video_url", videoUrl);
      }
      const initResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        { method: "POST", body: initParams, signal: AbortSignal.timeout(3e4) }
      );
      const initBody = await initResp.json();
      if (!initResp.ok || !initBody.id) {
        throw classifyInstagramError(
          initResp.status,
          initBody,
          `Instagram Reels container creation failed (${initResp.status})`
        );
      }
      creationId = initBody.id;
      if (video.buffer) {
        const uploadTarget = initBody.uri || `https://rupload.facebook.com/ig-api-upload/${graphVersion}/${creationId}`;
        const upResp = await fetch(uploadTarget, {
          method: "POST",
          headers: {
            Authorization: `OAuth ${input.accessToken}`,
            offset: "0",
            file_size: String(video.buffer.byteLength),
            "Content-Type": "application/octet-stream"
          },
          body: new Uint8Array(video.buffer),
          signal: AbortSignal.timeout(12e4)
        });
        if (!upResp.ok) {
          throw new PlatformApiError(
            "instagram",
            `Instagram resumable video upload failed (${upResp.status})`,
            upResp.status
          );
        }
      }
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    } else if (images.length === 1) {
      assertInstagramJpeg(images[0]);
      const imgUrl = images[0].publicFetchUrl || images[0].url;
      assertPublicHttpsMediaUrl(imgUrl, "image_url");
      const containerResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        {
          method: "POST",
          body: new URLSearchParams({
            access_token: input.accessToken,
            image_url: imgUrl,
            caption: input.formattedText
          }),
          signal: AbortSignal.timeout(3e4)
        }
      );
      const containerBody = await containerResp.json();
      if (!containerResp.ok || !containerBody.id) {
        throw classifyInstagramError(
          containerResp.status,
          containerBody,
          `Instagram image container creation failed (${containerResp.status})`
        );
      }
      creationId = containerBody.id;
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    } else {
      const selectedImages = images.slice(0, 10);
      for (const img of selectedImages) {
        assertInstagramJpeg(img);
        assertPublicHttpsMediaUrl(img.publicFetchUrl || img.url, "carousel image_url");
      }
      const childIds = [];
      for (const img of selectedImages) {
        const childResp = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
          {
            method: "POST",
            body: new URLSearchParams({
              access_token: input.accessToken,
              image_url: img.publicFetchUrl || img.url,
              is_carousel_item: "true"
            }),
            signal: AbortSignal.timeout(3e4)
          }
        );
        const childBody = await childResp.json();
        if (!childResp.ok || !childBody.id) {
          throw classifyInstagramError(
            childResp.status,
            childBody,
            `Instagram carousel item creation failed (${childResp.status})`
          );
        }
        childIds.push(childBody.id);
      }
      const carouselResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        {
          method: "POST",
          body: new URLSearchParams({
            access_token: input.accessToken,
            media_type: "CAROUSEL",
            children: childIds.join(","),
            caption: input.formattedText
          }),
          signal: AbortSignal.timeout(3e4)
        }
      );
      const carouselBody = await carouselResp.json();
      if (!carouselResp.ok || !carouselBody.id) {
        throw classifyInstagramError(
          carouselResp.status,
          carouselBody,
          `Instagram carousel container creation failed (${carouselResp.status})`
        );
      }
      creationId = carouselBody.id;
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    }
    const publishResp = await fetch(
      `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media_publish`,
      {
        method: "POST",
        body: new URLSearchParams({
          access_token: input.accessToken,
          creation_id: creationId
        }),
        signal: AbortSignal.timeout(3e4)
      }
    );
    const publishBody = await publishResp.json();
    if (!publishResp.ok || !publishBody.id) {
      throw classifyInstagramError(
        publishResp.status,
        publishBody,
        `Instagram media_publish failed (${publishResp.status})`
      );
    }
    const username = String(input.account.metadata["username"] || "");
    let platformUrl = username ? `https://www.instagram.com/${username}/` : "https://www.instagram.com/";
    try {
      const linkUrl = new URL(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(publishBody.id)}`);
      linkUrl.searchParams.set("fields", "permalink");
      linkUrl.searchParams.set("access_token", input.accessToken);
      const linkResp = await fetch(linkUrl.toString(), { signal: AbortSignal.timeout(8e3) });
      if (linkResp.ok) {
        const linkData = await linkResp.json();
        if (linkData.permalink) platformUrl = linkData.permalink;
      }
    } catch {
    }
    return {
      platformPostId: publishBody.id,
      platformUrl
    };
  }
};

// server/linkedin.ts
var LINKEDIN_AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
var LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
var LINKEDIN_USERINFO_URL = "https://api.linkedin.com/v2/userinfo";
var LINKEDIN_POSTS_URL = "https://api.linkedin.com/rest/posts";
var LINKEDIN_IMAGES_INIT_URL = "https://api.linkedin.com/rest/images?action=initializeUpload";
var LINKEDIN_OAUTH_SCOPES = ["openid", "profile", "email", "w_member_social"];
var DEFAULT_LINKEDIN_API_VERSION = "202611";
var DOCUMENTED_LINKEDIN_API_VERSIONS = /* @__PURE__ */ new Set([
  "202512",
  "202601",
  "202602",
  "202603",
  "202604",
  "202611"
]);
function validateLinkedInApiVersion(rawVersion, referenceDate = /* @__PURE__ */ new Date()) {
  const version = rawVersion?.trim() || DEFAULT_LINKEDIN_API_VERSION;
  const match = /^(20\d{2})(0[1-9]|1[0-2])(?:\.\d{2})?$/.exec(version);
  if (!match) {
    return {
      version,
      valid: false,
      documented: false,
      note: `Invalid format "${version}". Expected YYYYMM (e.g. 202611 or 202604).`
    };
  }
  const verYear = Number(match[1]);
  const verMonth = Number(match[2]);
  const baseYm = `${match[1]}${match[2]}`;
  const refYear = referenceDate.getUTCFullYear();
  const refMonth = referenceDate.getUTCMonth() + 1;
  const ageMonths = (refYear - verYear) * 12 + (refMonth - verMonth);
  if (ageMonths < 0) {
    return {
      version,
      valid: false,
      documented: false,
      note: `Version ${version} is ahead of current UTC month (${refYear}${String(refMonth).padStart(2, "0")}).`
    };
  }
  if (ageMonths >= 12) {
    return {
      version,
      valid: false,
      documented: DOCUMENTED_LINKEDIN_API_VERSIONS.has(baseYm),
      note: `Version ${version} is ${ageMonths} months old and past LinkedIn's 12-month support window (sunsetted).`
    };
  }
  const documented = DOCUMENTED_LINKEDIN_API_VERSIONS.has(baseYm);
  return {
    version,
    valid: true,
    documented,
    note: documented ? `Active documented version ${version}` : `Active calendar version ${version} (verify release in LinkedIn API docs)`
  };
}
function getLinkedInApiVersion() {
  const check = validateLinkedInApiVersion(getEffectiveLinkedInApiVersionRaw());
  return check.valid ? check.version : DEFAULT_LINKEDIN_API_VERSION;
}
function isLinkedInConfigured() {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  return Boolean(clientId && clientSecret);
}
function buildLinkedInAuthorizeUrl(state) {
  const { clientId } = getEffectiveLinkedInCredentials();
  if (!clientId) {
    throw new Error("LINKEDIN_CLIENT_ID is not configured on the server.");
  }
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: getLinkedInRedirectUri(),
    state,
    scope: LINKEDIN_OAUTH_SCOPES.join(" ")
  });
  return `${LINKEDIN_AUTHORIZE_URL}?${params.toString()}`;
}
async function exchangeLinkedInCode(code) {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  if (!clientId || !clientSecret) {
    throw new Error("LinkedIn client credentials are not configured.");
  }
  const resp = await fetch(LINKEDIN_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: getLinkedInRedirectUri(),
      client_id: clientId,
      client_secret: clientSecret
    })
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Token exchange failed (${resp.status})`);
  }
  return {
    access_token: data.access_token,
    expires_in: Number(data.expires_in ?? 5184e3),
    refresh_token: data.refresh_token,
    refresh_token_expires_in: data.refresh_token_expires_in,
    scope: data.scope
  };
}
async function refreshLinkedInToken(refreshToken) {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  if (!clientId || !clientSecret) {
    throw new Error("LinkedIn client credentials are not configured.");
  }
  const resp = await fetch(LINKEDIN_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret
    })
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Refresh failed (${resp.status})`);
  }
  return {
    access_token: data.access_token,
    expires_in: Number(data.expires_in ?? 5184e3),
    refresh_token: data.refresh_token || refreshToken,
    refresh_token_expires_in: data.refresh_token_expires_in,
    scope: data.scope
  };
}
async function fetchLinkedInMemberProfile(accessToken) {
  const resp = await fetch(LINKEDIN_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json"
    }
  });
  const data = await resp.json();
  if (!resp.ok || !data.sub) {
    throw new Error(data.message || `Failed to fetch LinkedIn userinfo (${resp.status})`);
  }
  return {
    sub: data.sub,
    name: data.name || [data.given_name, data.family_name].filter(Boolean).join(" ") || "LinkedIn Member",
    email: data.email || "",
    picture: data.picture || ""
  };
}
async function uploadImageBufferToLinkedIn(accessToken, ownerUrn, imageBuffer, mimeType) {
  const version = getLinkedInApiVersion();
  const initResp = await fetch(LINKEDIN_IMAGES_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: ownerUrn
      }
    })
  });
  const initBody = await initResp.json();
  if (!initResp.ok || !initBody.value?.uploadUrl || !initBody.value?.image) {
    throw new LinkedInApiError(
      initBody.message || `LinkedIn image initializeUpload failed (${initResp.status})`,
      initResp.status
    );
  }
  const uploadResp = await fetch(initBody.value.uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": mimeType || "image/jpeg"
    },
    body: new Uint8Array(imageBuffer)
  });
  if (!uploadResp.ok) {
    const errText = await uploadResp.text().catch(() => "");
    throw new LinkedInApiError(
      `LinkedIn image binary upload failed (${uploadResp.status}): ${errText.slice(0, 200)}`,
      uploadResp.status
    );
  }
  return initBody.value.image;
}
var LinkedInApiError = class extends Error {
  constructor(message, statusCode, retryAfterSec) {
    super(message);
    this.statusCode = statusCode;
    this.isTokenExpired = statusCode === 401;
    this.isPermanent = statusCode === 400 || statusCode === 401 || statusCode === 403 || statusCode === 422 || statusCode === 426;
    this.isUncertain = statusCode >= 500;
    this.retryAfterSec = retryAfterSec;
  }
};
async function publishToLinkedInPostsApi(input) {
  const version = getLinkedInApiVersion();
  const ownerUrn = input.personId.startsWith("urn:li:") ? input.personId : `urn:li:person:${input.personId}`;
  let contentPayload;
  if (input.images && input.images.length > 0) {
    const uploadedUrns = [];
    for (let i = 0; i < Math.min(input.images.length, 20); i++) {
      const img = input.images[i];
      const urn = await uploadImageBufferToLinkedIn(
        input.accessToken,
        ownerUrn,
        img.buffer,
        img.mimeType
      );
      uploadedUrns.push({
        id: urn,
        altText: (img.altText || `Post attachment ${i + 1}`).slice(0, 300)
      });
    }
    if (uploadedUrns.length === 1) {
      contentPayload = {
        media: {
          id: uploadedUrns[0].id,
          altText: uploadedUrns[0].altText
        }
      };
    } else if (uploadedUrns.length >= 2) {
      contentPayload = {
        multiImage: {
          images: uploadedUrns
        }
      };
    }
  } else if (input.article && input.article.source) {
    let thumbnailUrn;
    if (input.article.thumbnailImage) {
      try {
        thumbnailUrn = await uploadImageBufferToLinkedIn(
          input.accessToken,
          ownerUrn,
          input.article.thumbnailImage.buffer,
          input.article.thumbnailImage.mimeType
        );
      } catch (err) {
        console.warn("Article thumbnail upload failed, publishing without thumbnail:", err);
      }
    }
    contentPayload = {
      article: {
        source: input.article.source,
        title: (input.article.title || "News+ Article").slice(0, 200),
        description: (input.article.description || "").slice(0, 400),
        ...thumbnailUrn ? { thumbnail: thumbnailUrn } : {}
      }
    };
  }
  const body = {
    author: ownerUrn,
    commentary: input.commentary,
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: []
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
    ...contentPayload ? { content: contentPayload } : {}
  };
  const resp = await fetch(LINKEDIN_POSTS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3e4)
  });
  if (!resp.ok) {
    const retryAfterHeader = resp.headers.get("retry-after");
    const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : void 0;
    let message = `LinkedIn Posts API error (${resp.status})`;
    try {
      const errJson = await resp.json();
      if (errJson.message) message = `${errJson.message} (${resp.status})`;
    } catch {
      const txt = await resp.text().catch(() => "");
      if (txt) message = `${txt.slice(0, 220)} (${resp.status})`;
    }
    throw new LinkedInApiError(message, resp.status, Number.isFinite(retryAfterSec) ? retryAfterSec : void 0);
  }
  const restliId = resp.headers.get("x-restli-id") || resp.headers.get("x-linkedin-id") || "";
  return {
    platformPostId: restliId || `published-${Date.now()}`,
    rawStatus: resp.status
  };
}

// server/platforms/linkedin.ts
var LINKEDIN_VIDEOS_INIT_URL = "https://api.linkedin.com/rest/videos?action=initializeUpload";
var LINKEDIN_POSTS_URL2 = "https://api.linkedin.com/rest/posts";
async function uploadVideoToLinkedIn(accessToken, ownerUrn, videoBuffer, mimeType) {
  const version = getLinkedInApiVersion();
  const initResp = await fetch(LINKEDIN_VIDEOS_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: ownerUrn,
        fileSizeBytes: videoBuffer.byteLength,
        uploadCaptions: false,
        uploadThumbnail: false
      }
    })
  });
  const initBody = await initResp.json();
  if (!initResp.ok || !initBody.value?.video || !Array.isArray(initBody.value.uploadInstructions) || initBody.value.uploadInstructions.length === 0) {
    throw new PlatformApiError(
      "linkedin",
      initBody.message || `LinkedIn video initializeUpload failed (${initResp.status})`,
      initResp.status
    );
  }
  const uploadedPartIds = [];
  for (const part of initBody.value.uploadInstructions) {
    const chunk = videoBuffer.subarray(part.firstByte, part.lastByte + 1);
    const putResp = await fetch(part.uploadUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": mimeType || "video/mp4"
      },
      body: new Uint8Array(chunk)
    });
    if (!putResp.ok) {
      throw new PlatformApiError(
        "linkedin",
        `LinkedIn video chunk upload failed (${putResp.status})`,
        putResp.status
      );
    }
    const etag = putResp.headers.get("etag");
    if (etag) uploadedPartIds.push(etag);
  }
  const finResp = await fetch("https://api.linkedin.com/rest/videos?action=finalizeUpload", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      finalizeUploadRequest: {
        video: initBody.value.video,
        uploadToken: "",
        uploadedPartIds
      }
    })
  });
  if (!finResp.ok) {
    throw new PlatformApiError(
      "linkedin",
      `LinkedIn video finalizeUpload failed (${finResp.status})`,
      finResp.status
    );
  }
  return initBody.value.video;
}
var linkedinAdapter = {
  platform: "linkedin",
  isConfigured() {
    return isLinkedInConfigured();
  },
  buildAuthorizeUrl({ state }) {
    return buildLinkedInAuthorizeUrl(state);
  },
  async exchangeAuthorizationCode({ code }) {
    const token = await exchangeLinkedInCode(code);
    const profile = await fetchLinkedInMemberProfile(token.access_token);
    return [
      {
        platform: "linkedin",
        accountType: "personal",
        platformAccountId: profile.sub,
        profileUrl: "",
        displayName: profile.name,
        email: profile.email,
        avatarUrl: profile.picture,
        accessToken: token.access_token,
        refreshToken: token.refresh_token || "",
        expiresInSec: token.expires_in,
        scopes: token.scope || LINKEDIN_OAUTH_SCOPES.join(" "),
        metadata: { sub: profile.sub }
      }
    ];
  },
  async refreshAccessToken(refreshToken) {
    const refreshed = await refreshLinkedInToken(refreshToken);
    return {
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token,
      expiresInSec: refreshed.expires_in
    };
  },
  async testConnection({ accessToken }) {
    const profile = await fetchLinkedInMemberProfile(accessToken);
    return {
      reachable: true,
      displayName: profile.name,
      accountIdentifier: profile.sub,
      message: `Verified member token for ${profile.name} (${profile.sub}) via /v2/userinfo.`,
      details: {
        apiVersion: getLinkedInApiVersion(),
        memberName: profile.name,
        memberSub: profile.sub
      }
    };
  },
  async publish(input) {
    const videos = input.media.filter((m) => m.kind === "video" && m.buffer);
    const requestedImages = input.media.filter((m) => m.kind === "image");
    const images = requestedImages.filter((m) => Boolean(m.buffer)).map((m) => ({
      buffer: m.buffer,
      mimeType: m.mimeType || "image/jpeg",
      altText: m.altText || input.title || "LinkedIn image attachment"
    }));
    const articleImage = input.articleThumbnail ? [{
      buffer: input.articleThumbnail.buffer,
      mimeType: input.articleThumbnail.mimeType || "image/jpeg",
      altText: input.articleTitle || input.title || "News+ article image"
    }] : [];
    const publishImages = images.length > 0 ? images : articleImage;
    if (requestedImages.length > 0 && images.length === 0 && videos.length === 0 && !input.articleUrl) {
      throw new PlatformApiError(
        "linkedin",
        "Attached LinkedIn image media could not be loaded for upload. Re-upload the image or verify its HTTPS URL.",
        400,
        { isPermanent: true }
      );
    }
    try {
      if (videos.length > 0 && videos[0]?.buffer) {
        const version = getLinkedInApiVersion();
        const ownerUrn = input.account.platformAccountId.startsWith("urn:li:") ? input.account.platformAccountId : `urn:li:person:${input.account.platformAccountId}`;
        const videoUrn = await uploadVideoToLinkedIn(
          input.accessToken,
          ownerUrn,
          videos[0].buffer,
          videos[0].mimeType || "video/mp4"
        );
        const resp = await fetch(LINKEDIN_POSTS_URL2, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${input.accessToken}`,
            "LinkedIn-Version": version,
            "X-Restli-Protocol-Version": "2.0.0",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            author: ownerUrn,
            commentary: input.formattedText,
            visibility: "PUBLIC",
            distribution: {
              feedDistribution: "MAIN_FEED",
              targetEntities: [],
              thirdPartyDistributionChannels: []
            },
            content: {
              media: {
                title: (input.title || "News+ Video").slice(0, 200),
                id: videoUrn
              }
            },
            lifecycleState: "PUBLISHED",
            isReshareDisabledByAuthor: false
          }),
          signal: AbortSignal.timeout(3e4)
        });
        if (!resp.ok) {
          throw new LinkedInApiError(`LinkedIn video post failed (${resp.status})`, resp.status);
        }
        const postId = resp.headers.get("x-restli-id") || resp.headers.get("x-linkedin-id") || `published-${Date.now()}`;
        return { platformPostId: postId };
      }
      let result;
      try {
        result = await publishToLinkedInPostsApi({
          accessToken: input.accessToken,
          personId: input.account.platformAccountId,
          commentary: input.formattedText,
          images: publishImages.length > 0 ? publishImages : void 0,
          article: publishImages.length === 0 && input.articleUrl ? {
            source: input.articleUrl,
            title: input.articleTitle || input.title || "News+ Story",
            description: input.articleSummary || "",
            thumbnailImage: input.articleThumbnail
          } : void 0
        });
      } catch (publishErr) {
        const usingAutoArticleImage = images.length === 0 && requestedImages.length === 0 && articleImage.length > 0;
        const isAuthErr = publishErr instanceof LinkedInApiError && (publishErr.isTokenExpired || publishErr.statusCode === 401 || publishErr.statusCode === 403);
        if (!usingAutoArticleImage || isAuthErr) {
          throw publishErr;
        }
        console.warn(
          "[LinkedIn] Featured article image upload failed, falling back to article link card:",
          publishErr instanceof Error ? publishErr.message : String(publishErr)
        );
        result = await publishToLinkedInPostsApi({
          accessToken: input.accessToken,
          personId: input.account.platformAccountId,
          commentary: input.formattedText,
          article: input.articleUrl ? {
            source: input.articleUrl,
            title: input.articleTitle || input.title || "News+ Story",
            description: input.articleSummary || ""
          } : void 0
        });
      }
      return {
        platformPostId: result.platformPostId
      };
    } catch (err) {
      if (err instanceof PlatformApiError) throw err;
      if (err instanceof LinkedInApiError) {
        throw new PlatformApiError("linkedin", err.message, err.statusCode, {
          isTokenExpired: err.isTokenExpired,
          isPermanent: err.isPermanent,
          isUncertain: err.isUncertain,
          retryAfterSec: err.retryAfterSec
        });
      }
      throw err;
    }
  }
};

// server/platforms/tiktok.ts
var TIKTOK_OAUTH_SCOPES = ["user.info.basic", "video.upload", "video.publish"];
var TIKTOK_AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
var TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
var TIKTOK_USERINFO_URL = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,username";
var TIKTOK_CREATOR_INFO_URL = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/";
var TIKTOK_VIDEO_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/video/init/";
var TIKTOK_INBOX_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";
var TIKTOK_PHOTO_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/content/init/";
var TIKTOK_STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/";
function classifyTikTokError(status, errObj, fallback) {
  const code = errObj?.code || "";
  const msg = errObj?.message ? `${errObj.message} (${code || status})` : fallback;
  const isTokenExpired = status === 401 || code === "access_token_invalid" || code === "invalid_token";
  return new PlatformApiError("tiktok", msg, status, {
    isTokenExpired,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500
  });
}
async function pollTikTokPublishStatus(accessToken, publishId) {
  for (let attempt = 0; attempt < 15; attempt++) {
    const resp = await fetch(TIKTOK_STATUS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8"
      },
      body: JSON.stringify({ publish_id: publishId }),
      signal: AbortSignal.timeout(12e3)
    });
    if (!resp.ok) break;
    const body = await resp.json();
    const st = body.data?.status;
    if (st === "PUBLISH_COMPLETE" || st === "SEND_TO_USER_INBOX") {
      const publicId = body.data?.publicaly_available_post_id?.[0];
      return { status: st, publicPostId: publicId ? String(publicId) : void 0 };
    }
    if (st === "FAILED") {
      throw new PlatformApiError(
        "tiktok",
        `TikTok publish failed: ${body.data?.fail_reason || "unknown reason"}`,
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { status: "PROCESSING_SUBMITTED" };
}
var tiktokAdapter = {
  platform: "tiktok",
  isConfigured() {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    return Boolean(clientKey && clientSecret);
  },
  buildAuthorizeUrl({ state, codeChallenge }) {
    const { clientKey } = getEffectiveTikTokCredentials();
    if (!clientKey) {
      throw new Error("TIKTOK_CLIENT_KEY is not configured on the server.");
    }
    if (!codeChallenge) {
      throw new Error("PKCE code_challenge is required for TikTok Login Kit v2.");
    }
    const params = new URLSearchParams({
      client_key: clientKey,
      response_type: "code",
      scope: TIKTOK_OAUTH_SCOPES.join(","),
      redirect_uri: getPlatformRedirectUri("tiktok"),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256"
    });
    return `${TIKTOK_AUTHORIZE_URL}?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, codeVerifier, redirectUri }) {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    if (!clientKey || !clientSecret) {
      throw new Error("TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured.");
    }
    const bodyParams = new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri || getPlatformRedirectUri("tiktok")
    });
    if (codeVerifier) {
      bodyParams.set("code_verifier", codeVerifier);
    }
    const tokenResp = await fetch(TIKTOK_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: bodyParams,
      signal: AbortSignal.timeout(15e3)
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new PlatformApiError(
        "tiktok",
        tokenData.error_description || tokenData.error || `TikTok token exchange failed (${tokenResp.status})`,
        tokenResp.status
      );
    }
    const userResp = await fetch(TIKTOK_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(15e3)
    });
    const userBody = await userResp.json();
    if (!userResp.ok || userBody.error?.code && userBody.error.code !== "ok") {
      throw classifyTikTokError(
        userResp.status,
        userBody.error,
        `TikTok user info query failed (${userResp.status})`
      );
    }
    const user = userBody.data?.user;
    const openId = user?.open_id || tokenData.open_id || "";
    if (!openId) {
      throw new PlatformApiError(
        "tiktok",
        userBody.error?.message || "TikTok user info missing open_id",
        userResp.status || 400
      );
    }
    const item = {
      platform: "tiktok",
      accountType: "creator",
      platformAccountId: openId,
      profileUrl: user?.username ? `https://www.tiktok.com/@${user.username}` : "https://www.tiktok.com/",
      displayName: user?.display_name || (user?.username ? `@${user.username}` : `TikTok ${openId}`),
      email: "",
      avatarUrl: user?.avatar_url || "",
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || "",
      expiresInSec: Number(tokenData.expires_in ?? 86400),
      scopes: tokenData.scope || TIKTOK_OAUTH_SCOPES.join(","),
      metadata: {
        openId,
        username: user?.username || ""
      }
    };
    return [item];
  },
  async refreshAccessToken(refreshToken) {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    if (!clientKey || !clientSecret) {
      throw new Error("TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured.");
    }
    const resp = await fetch(TIKTOK_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken
      }),
      signal: AbortSignal.timeout(15e3)
    });
    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
      throw new PlatformApiError(
        "tiktok",
        data.error_description || data.error || `TikTok token refresh failed (${resp.status})`,
        resp.status
      );
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresInSec: Number(data.expires_in ?? 86400)
    };
  },
  async testConnection({ accessToken, platformAccountId }) {
    const resp = await fetch(TIKTOK_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(12e3)
    });
    const body = await resp.json();
    if (!resp.ok || body.error?.code && body.error.code !== "ok") {
      throw classifyTikTokError(resp.status, body.error, `TikTok user probe failed (${resp.status})`);
    }
    const u = body.data?.user;
    return {
      reachable: true,
      displayName: u?.display_name || platformAccountId,
      accountIdentifier: u?.username || u?.open_id || platformAccountId,
      message: `Verified TikTok creator token for ${u?.display_name || platformAccountId}.`,
      details: {
        openId: u?.open_id || platformAccountId,
        username: u?.username || ""
      }
    };
  },
  async publish(input) {
    const video = input.media.find((m) => m.kind === "video" && m.buffer);
    const images = input.media.filter((m) => m.kind === "image");
    if (!video && images.length === 0) {
      throw new PlatformApiError(
        "tiktok",
        "TikTok Content Posting API v2 requires a video upload or photo carousel.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    const creatorResp = await fetch(TIKTOK_CREATOR_INFO_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8"
      },
      body: "{}",
      signal: AbortSignal.timeout(12e3)
    });
    const creatorBody = await creatorResp.json().catch(() => ({}));
    if (!creatorResp.ok || creatorBody.error?.code && creatorBody.error.code !== "ok") {
      throw classifyTikTokError(
        creatorResp.status,
        creatorBody.error,
        `TikTok creator_info query failed (${creatorResp.status})`
      );
    }
    const allowedPrivacy = creatorBody.data?.privacy_level_options || ["SELF_ONLY"];
    const requestedPrivacy = input.platformConfig.tiktokPrivacyLevel || "SELF_ONLY";
    const postMode = input.platformConfig.tiktokPostMode || "DIRECT_POST";
    if (postMode === "DIRECT_POST" && !isTikTokAppAudited() && requestedPrivacy !== "SELF_ONLY") {
      throw new PlatformApiError(
        "tiktok",
        "TikTok app is unaudited (TIKTOK_APP_AUDITED=false). Direct posting is restricted to SELF_ONLY visibility until TikTok Content Posting API audit approval is granted.",
        403,
        { isPermanent: true, isUncertain: false }
      );
    }
    if (postMode === "DIRECT_POST" && !allowedPrivacy.includes(requestedPrivacy)) {
      throw new PlatformApiError(
        "tiktok",
        `Requested TikTok privacy level "${requestedPrivacy}" is not permitted by creator_info (${allowedPrivacy.join(", ")}).`,
        403,
        { isPermanent: true, isUncertain: false }
      );
    }
    const effectivePrivacy = requestedPrivacy;
    const disableDuet = Boolean(input.platformConfig.tiktokDisableDuet || creatorBody.data?.duet_disabled);
    const disableComment = Boolean(input.platformConfig.tiktokDisableComment || creatorBody.data?.comment_disabled);
    const disableStitch = Boolean(input.platformConfig.tiktokDisableStitch || creatorBody.data?.stitch_disabled);
    if (video && video.buffer) {
      const videoSize = video.buffer.byteLength;
      const chunkSize = Math.min(videoSize, 10 * 1024 * 1024);
      const totalChunkCount = Math.max(1, Math.ceil(videoSize / chunkSize));
      const isInboxDraft = postMode === "MEDIA_UPLOAD";
      const initEndpoint = isInboxDraft ? TIKTOK_INBOX_INIT_URL : TIKTOK_VIDEO_INIT_URL;
      const initPayload = isInboxDraft ? {
        source_info: {
          source: "FILE_UPLOAD",
          video_size: videoSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount
        }
      } : {
        post_info: {
          title: input.formattedText.slice(0, 2200),
          privacy_level: effectivePrivacy,
          disable_duet: disableDuet,
          disable_comment: disableComment,
          disable_stitch: disableStitch
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: videoSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount
        }
      };
      const initResp = await fetch(initEndpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8"
        },
        body: JSON.stringify(initPayload),
        signal: AbortSignal.timeout(2e4)
      });
      const initBody = await initResp.json();
      if (!initResp.ok || !initBody.data?.publish_id || !initBody.data?.upload_url || initBody.error?.code && initBody.error.code !== "ok") {
        throw classifyTikTokError(
          initResp.status,
          initBody.error,
          `TikTok video init failed (${initResp.status})`
        );
      }
      for (let i = 0; i < totalChunkCount; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, videoSize) - 1;
        const slice = video.buffer.subarray(start, end + 1);
        const putResp = await fetch(initBody.data.upload_url, {
          method: "PUT",
          headers: {
            "Content-Type": video.mimeType || "video/mp4",
            "Content-Length": String(slice.byteLength),
            "Content-Range": `bytes ${start}-${end}/${videoSize}`
          },
          body: new Uint8Array(slice),
          signal: AbortSignal.timeout(12e4)
        });
        if (!putResp.ok) {
          throw new PlatformApiError(
            "tiktok",
            `TikTok video chunk upload failed (${putResp.status})`,
            putResp.status
          );
        }
      }
      const finalStatus = await pollTikTokPublishStatus(input.accessToken, initBody.data.publish_id);
      const username2 = String(input.account.metadata["username"] || "");
      return {
        platformPostId: finalStatus.publicPostId || initBody.data.publish_id,
        platformUrl: username2 ? `https://www.tiktok.com/@${username2}` : "https://www.tiktok.com/",
        metadata: {
          publishId: initBody.data.publish_id,
          privacyLevel: effectivePrivacy,
          status: finalStatus.status
        }
      };
    }
    const photoUrls = images.map((img) => img.publicFetchUrl || img.url).slice(0, 35);
    for (const photoUrl of photoUrls) {
      let parsed;
      try {
        parsed = validateExternalHttpUrl(photoUrl);
      } catch (err) {
        throw new PlatformApiError(
          "tiktok",
          `TikTok photo PULL_FROM_URL requires a publicly reachable HTTPS APP_URL (rejected "${photoUrl}": ${err instanceof Error ? err.message : "invalid URL"}).`,
          400,
          { isPermanent: true, isUncertain: false }
        );
      }
      if (parsed.protocol !== "https:") {
        throw new PlatformApiError(
          "tiktok",
          `TikTok photo PULL_FROM_URL requires HTTPS image URLs on a verified domain (got ${parsed.protocol}).`,
          400,
          { isPermanent: true, isUncertain: false }
        );
      }
    }
    const photoInitResp = await fetch(TIKTOK_PHOTO_INIT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8"
      },
      body: JSON.stringify({
        post_info: {
          title: (input.title || input.articleTitle || "News+ Update").slice(0, 90),
          description: input.formattedText.slice(0, 2200),
          privacy_level: effectivePrivacy,
          disable_comment: disableComment,
          auto_add_music: true
        },
        source_info: {
          source: "PULL_FROM_URL",
          photo_cover_index: 0,
          photo_images: photoUrls
        },
        post_mode: postMode,
        media_type: "PHOTO"
      }),
      signal: AbortSignal.timeout(3e4)
    });
    const photoBody = await photoInitResp.json();
    if (!photoInitResp.ok || !photoBody.data?.publish_id || photoBody.error?.code && photoBody.error.code !== "ok") {
      throw classifyTikTokError(
        photoInitResp.status,
        photoBody.error,
        `TikTok photo post init failed (${photoInitResp.status})`
      );
    }
    const photoStatus = await pollTikTokPublishStatus(input.accessToken, photoBody.data.publish_id);
    const username = String(input.account.metadata["username"] || "");
    return {
      platformPostId: photoStatus.publicPostId || photoBody.data.publish_id,
      platformUrl: username ? `https://www.tiktok.com/@${username}` : "https://www.tiktok.com/",
      metadata: {
        publishId: photoBody.data.publish_id,
        privacyLevel: effectivePrivacy,
        status: photoStatus.status
      }
    };
  }
};

// server/platforms/youtube.ts
var YOUTUBE_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/userinfo.profile"
];
var GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
var GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
var YOUTUBE_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=50";
var YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
var youtubeAdapter = {
  platform: "youtube",
  isConfigured() {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    return Boolean(clientId && clientSecret);
  },
  buildAuthorizeUrl({ state }) {
    const { clientId } = getEffectiveGoogleCredentials();
    if (!clientId) {
      throw new Error("GOOGLE_CLIENT_ID is not configured on the server.");
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getPlatformRedirectUri("youtube"),
      response_type: "code",
      scope: YOUTUBE_OAUTH_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state
    });
    return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    if (!clientId || !clientSecret) {
      throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.");
    }
    const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri || getPlatformRedirectUri("youtube"),
        grant_type: "authorization_code"
      }),
      signal: AbortSignal.timeout(15e3)
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new PlatformApiError(
        "youtube",
        tokenData.error_description || tokenData.error || `Google OAuth token exchange failed (${tokenResp.status})`,
        tokenResp.status
      );
    }
    const chResp = await fetch(YOUTUBE_CHANNELS_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(15e3)
    });
    const chData = await chResp.json();
    if (!chResp.ok) {
      throw new PlatformApiError(
        "youtube",
        chData.error?.message || `Failed to query YouTube channels (${chResp.status})`,
        chResp.status
      );
    }
    const channels = chData.items || [];
    if (channels.length === 0) {
      throw new Error(
        "No YouTube channel found on this Google account. Create a YouTube channel before connecting."
      );
    }
    return channels.map((channel) => {
      const customHandle = channel.snippet?.customUrl || "";
      return {
        platform: "youtube",
        accountType: "channel",
        platformAccountId: channel.id,
        profileUrl: customHandle ? `https://www.youtube.com/${customHandle}` : `https://www.youtube.com/channel/${channel.id}`,
        displayName: channel.snippet?.title || `YouTube Channel ${channel.id}`,
        email: "",
        avatarUrl: channel.snippet?.thumbnails?.medium?.url || channel.snippet?.thumbnails?.default?.url || "",
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || "",
        expiresInSec: Number(tokenData.expires_in ?? 3600),
        scopes: tokenData.scope || YOUTUBE_OAUTH_SCOPES.join(" "),
        metadata: {
          channelId: channel.id,
          customUrl: customHandle
        }
      };
    });
  },
  async refreshAccessToken(refreshToken) {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    if (!clientId || !clientSecret) {
      throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.");
    }
    const resp = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token"
      }),
      signal: AbortSignal.timeout(15e3)
    });
    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
      throw new PlatformApiError(
        "youtube",
        data.error_description || data.error || `Google refresh token failed (${resp.status})`,
        resp.status
      );
    }
    return {
      accessToken: data.access_token,
      refreshToken,
      expiresInSec: Number(data.expires_in ?? 3600)
    };
  },
  async testConnection({ accessToken, platformAccountId }) {
    const resp = await fetch(YOUTUBE_CHANNELS_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(12e3)
    });
    const body = await resp.json();
    if (!resp.ok) {
      throw new PlatformApiError(
        "youtube",
        body.error?.message || `YouTube channels probe failed (${resp.status})`,
        resp.status
      );
    }
    const ch = body.items?.find((item) => item.id === platformAccountId) ?? (platformAccountId ? void 0 : body.items?.[0]);
    if (!ch) {
      throw new PlatformApiError(
        "youtube",
        `YouTube channel ${platformAccountId || "(default)"} was not returned by this Google OAuth token.`,
        404
      );
    }
    return {
      reachable: true,
      displayName: ch.snippet?.title || platformAccountId,
      accountIdentifier: ch.id || platformAccountId,
      message: `Verified YouTube channel ${ch.snippet?.title || platformAccountId} via YouTube Data API v3.`,
      details: {
        channelId: ch.id || platformAccountId,
        customUrl: ch.snippet?.customUrl || "",
        appAudited: isYouTubeAppAudited()
      }
    };
  },
  async publish(input) {
    const video = input.media.find((m) => m.kind === "video" && m.buffer);
    if (!video || !video.buffer) {
      throw new PlatformApiError(
        "youtube",
        "YouTube Data API v3 requires a video binary upload (MP4, MOV, or WebM).",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    const videoTitle = (input.platformConfig.youtubeTitle || input.title || input.articleTitle || "").trim().slice(0, 100);
    if (!videoTitle) {
      throw new PlatformApiError("youtube", "YouTube video title is required.", 400, {
        isPermanent: true,
        isUncertain: false
      });
    }
    const privacyStatus = input.platformConfig.youtubePrivacyStatus || "private";
    if (!isYouTubeAppAudited() && privacyStatus !== "private") {
      throw new PlatformApiError(
        "youtube",
        "YouTube app is unaudited (YOUTUBE_APP_AUDITED=false). Unaudited API projects can only upload private videos until YouTube Data API compliance audit approval is granted.",
        403,
        { isPermanent: true, isUncertain: false }
      );
    }
    const mimeType = video.mimeType || "video/mp4";
    const initResp = await fetch(YOUTUBE_UPLOAD_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(video.buffer.byteLength),
        "X-Upload-Content-Type": mimeType
      },
      body: JSON.stringify({
        snippet: {
          title: videoTitle,
          description: input.formattedText.slice(0, 5e3),
          tags: input.hashtags.map((t) => t.replace(/^#/, "")).slice(0, 15),
          categoryId: input.platformConfig.youtubeCategoryId || "25"
          // News & Politics
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: Boolean(input.platformConfig.youtubeMadeForKids)
        }
      }),
      signal: AbortSignal.timeout(3e4)
    });
    if (!initResp.ok) {
      const errBody = await initResp.json().catch(() => ({}));
      throw new PlatformApiError(
        "youtube",
        errBody.error?.message || `YouTube upload session init failed (${initResp.status})`,
        initResp.status
      );
    }
    const uploadLocation = initResp.headers.get("location");
    if (!uploadLocation) {
      throw new PlatformApiError(
        "youtube",
        "YouTube resumable upload session did not return a Location header.",
        500
      );
    }
    const putResp = await fetch(uploadLocation, {
      method: "PUT",
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(video.buffer.byteLength)
      },
      body: new Uint8Array(video.buffer),
      signal: AbortSignal.timeout(18e4)
    });
    const putBody = await putResp.json().catch(() => ({}));
    if (!putResp.ok || !putBody.id) {
      throw new PlatformApiError(
        "youtube",
        putBody.error?.message || `YouTube video binary upload failed (${putResp.status})`,
        putResp.status
      );
    }
    return {
      platformPostId: putBody.id,
      platformUrl: `https://www.youtube.com/watch?v=${putBody.id}`,
      metadata: { privacyStatus }
    };
  }
};

// server/platforms/registry.ts
var ADAPTERS = {
  linkedin: linkedinAdapter,
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  youtube: youtubeAdapter,
  tiktok: tiktokAdapter
};
function getPlatformAdapter(platform) {
  const adapter = ADAPTERS[platform];
  if (!adapter) {
    throw new Error(`Unsupported publishing platform: ${String(platform)}`);
  }
  return adapter;
}

// server/rules.ts
function normalizeHashtag(raw) {
  const cleaned = raw.trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
  return cleaned ? `#${cleaned}` : "";
}
function normalizeHashtags(tags) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const tag of tags) {
    const norm = normalizeHashtag(tag);
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}
var LINKEDIN_MAX_COMMENTARY_LENGTH = 3e3;
function buildLinkedInCommentary(content, hashtags, articleUrl) {
  const base = content.trim();
  const normalizedTags = normalizeHashtags(hashtags);
  const missingTags = normalizedTags.filter(
    (tag) => !base.toLowerCase().includes(tag.toLowerCase())
  );
  const parts = [base];
  if (articleUrl && articleUrl.trim() && !base.includes(articleUrl.trim())) {
    parts.push(`Read full story on News+: ${articleUrl.trim()}`);
  }
  if (missingTags.length > 0) {
    parts.push(missingTags.join(" "));
  }
  const combined = parts.filter(Boolean).join("\n\n");
  if (combined.length <= LINKEDIN_MAX_COMMENTARY_LENGTH) {
    return combined;
  }
  return `${combined.slice(0, LINKEDIN_MAX_COMMENTARY_LENGTH - 1).trimEnd()}\u2026`;
}
function formatPlatformContent(platform, input) {
  if (platform === "linkedin") {
    const text = buildLinkedInCommentary(input.content, input.hashtags, input.articleUrl);
    return {
      text,
      title: (input.title || "").trim(),
      hashtags: normalizeHashtags(input.hashtags)
    };
  }
  const spec = getPlatformSpec(platform);
  const base = input.content.trim();
  const normalizedTags = normalizeHashtags(input.hashtags).slice(0, spec.maxHashtags);
  const missingTags = normalizedTags.filter(
    (tag) => !base.toLowerCase().includes(tag.toLowerCase())
  );
  const parts = [base];
  const urlTrimmed = (input.articleUrl || "").trim();
  if ((platform === "facebook" || platform === "youtube") && urlTrimmed && !base.includes(urlTrimmed)) {
    parts.push(`Full story on News+: ${urlTrimmed}`);
  } else if (platform === "instagram" && urlTrimmed && !base.includes(urlTrimmed) && !base.toLowerCase().includes("newsplus.ink")) {
    parts.push("Full coverage on News+ (newsplus.ink)");
  }
  if (missingTags.length > 0) {
    parts.push(missingTags.join(" "));
  }
  let combined = parts.filter(Boolean).join("\n\n");
  if (combined.length > spec.maxCaptionLength) {
    combined = `${combined.slice(0, spec.maxCaptionLength - 1).trimEnd()}\u2026`;
  }
  const formattedTitle = (input.title || "").trim().slice(0, spec.maxTitleLength);
  return {
    text: combined,
    title: formattedTitle,
    hashtags: normalizedTags
  };
}
function inferMediaKind(url, mimeType) {
  if (mimeType?.startsWith("video/")) return "video";
  const cleanUrl = url.split("?")[0].toLowerCase();
  if (cleanUrl.endsWith(".mp4") || cleanUrl.endsWith(".mov") || cleanUrl.endsWith(".webm") || cleanUrl.endsWith(".m4v")) {
    return "video";
  }
  return "image";
}
function normalizeMediaItems(mediaUrls, mediaItems) {
  const byUrl = /* @__PURE__ */ new Map();
  for (const item of mediaItems || []) {
    if (!item?.url) continue;
    byUrl.set(item.url, {
      url: item.url,
      kind: item.kind === "video" ? "video" : inferMediaKind(item.url, item.mimeType),
      mimeType: item.mimeType,
      fileName: item.fileName,
      sizeBytes: item.sizeBytes
    });
  }
  for (const url of mediaUrls || []) {
    if (!url || byUrl.has(url)) continue;
    byUrl.set(url, {
      url,
      kind: inferMediaKind(url)
    });
  }
  return Array.from(byUrl.values());
}
function validatePostForPlatform(input, complianceOverride) {
  const compliance = complianceOverride ?? input.compliance;
  const spec = getPlatformSpec(input.platform);
  const images = input.mediaItems.filter((m) => m.kind === "image");
  const videos = input.mediaItems.filter((m) => m.kind === "video");
  if (!input.content.trim()) {
    return { ok: false, reason: "Post text / caption cannot be empty." };
  }
  const formatted = formatPlatformContent(input.platform, {
    content: input.content,
    hashtags: input.hashtags,
    articleUrl: input.articleUrl,
    title: input.platformConfig?.youtubeTitle || input.title
  });
  if (formatted.text.length > spec.maxCaptionLength) {
    return {
      ok: false,
      reason: `${spec.label} caption exceeds maximum ${spec.maxCaptionLength} characters.`
    };
  }
  if (input.platform === "instagram") {
    if (images.length === 0 && videos.length === 0) {
      return {
        ok: false,
        reason: "Instagram Graph API requires at least one JPEG image or Reels video. Text-only Instagram posts are not permitted."
      };
    }
    if (images.length > spec.mediaLimits.maxImages) {
      return {
        ok: false,
        reason: `Instagram supports at most ${spec.mediaLimits.maxImages} images per carousel.`
      };
    }
    for (const img of images) {
      const mime = (img.mimeType || "").toLowerCase();
      const urlClean = img.url.split("?")[0].toLowerCase();
      const isNonJpegMime = Boolean(mime && mime !== "image/jpeg" && mime !== "image/jpg");
      const isExplicitNonJpegExt = !mime && /\.(png|gif|webp|bmp|svg)$/i.test(urlClean);
      if (isNonJpegMime || isExplicitNonJpegExt) {
        return {
          ok: false,
          reason: "Instagram Graph API image containers only accept JPEG (image/jpeg) files. Upload a .jpg/.jpeg image or a Reels MP4/MOV video."
        };
      }
    }
  }
  if (input.platform === "youtube") {
    if (videos.length === 0) {
      return {
        ok: false,
        reason: "YouTube Data API v3 requires a video upload (MP4, MOV, or WebM) to publish a video."
      };
    }
    const ytTitle = (input.platformConfig?.youtubeTitle || input.title || "").trim();
    if (!ytTitle) {
      return {
        ok: false,
        reason: "YouTube requires a Video Title (max 100 characters)."
      };
    }
    const ytAudited = compliance?.youtubeAppAudited ?? true;
    const requestedYtPrivacy = input.platformConfig?.youtubePrivacyStatus || "private";
    if (!ytAudited && requestedYtPrivacy !== "private") {
      return {
        ok: false,
        reason: 'YouTube app has not passed Google API Services Compliance Audit (YOUTUBE_APP_AUDITED=false). Unaudited apps can only upload with "private" visibility.'
      };
    }
  }
  if (input.platform === "tiktok") {
    if (videos.length === 0 && images.length === 0) {
      return {
        ok: false,
        reason: "TikTok Content Posting API v2 requires a video file or photo carousel images."
      };
    }
    const ttAudited = compliance?.tiktokAppAudited ?? true;
    const requestedTtPrivacy = input.platformConfig?.tiktokPrivacyLevel || "SELF_ONLY";
    if (!ttAudited && requestedTtPrivacy !== "SELF_ONLY") {
      return {
        ok: false,
        reason: 'TikTok app has not passed Content Posting API Audit (TIKTOK_APP_AUDITED=false). Unaudited apps are restricted to "SELF_ONLY" (private) visibility.'
      };
    }
  }
  if (input.platform === "facebook") {
    if (images.length > spec.mediaLimits.maxImages) {
      return {
        ok: false,
        reason: `Facebook Pages support up to ${spec.mediaLimits.maxImages} attached photos per post.`
      };
    }
    const fbType = input.platformConfig?.facebookPostType || "auto";
    if (fbType === "photo" && images.length === 0) {
      return {
        ok: false,
        reason: "Facebook Page photo post requires at least 1 attached image."
      };
    }
    if (fbType === "video" && videos.length === 0) {
      return {
        ok: false,
        reason: "Facebook Page video post requires an attached video."
      };
    }
    if (fbType === "link" && !(input.articleUrl || "").trim()) {
      return {
        ok: false,
        reason: "Facebook Page link post requires an Attached Article URL."
      };
    }
  }
  if (input.platform === "linkedin" && images.length > spec.mediaLimits.maxImages) {
    return {
      ok: false,
      reason: `LinkedIn supports up to ${spec.mediaLimits.maxImages} images per post.`
    };
  }
  return { ok: true };
}
function validateApprovalForPublish(post, settings) {
  if (post.status === "published") {
    return { ok: false, reason: "Post has already been published." };
  }
  if (post.status === "publishing") {
    return { ok: false, reason: "Post publication is already in progress." };
  }
  if (post.status === "cancelled") {
    return { ok: false, reason: "Cancelled posts cannot be published." };
  }
  const mustBeApproved = post.approvalRequired || settings.require_approval_for_all || post.aiGenerated && settings.require_approval_for_ai;
  if (mustBeApproved && (!post.approvedBy || !post.approvedAt)) {
    return {
      ok: false,
      reason: post.aiGenerated ? "Approval policy blocks publishing AI-generated content until an Admin approves it." : "Approval policy requires Admin approval before publishing or scheduling."
    };
  }
  return { ok: true };
}

// server/scheduler.ts
import crypto5 from "node:crypto";

// server/editorial.ts
var DEFAULT_EDITORIAL_WEIGHTS = {
  sports: 30,
  entertainment: 25,
  politics: 20,
  business_tech: 15,
  other: 10
};
var EDITORIAL_CATEGORY_ORDER = [
  "sports",
  "entertainment",
  "politics",
  "business_tech",
  "other"
];
var EDITORIAL_CATEGORY_LABELS = {
  sports: "Sports",
  entertainment: "Entertainment",
  politics: "Politics & Governance",
  business_tech: "Business & Tech",
  other: "Other News"
};
var TRACKING_QUERY_PARAMS = /* @__PURE__ */ new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "source",
  "si",
  "igshid",
  "ocid",
  "cmpid"
]);
var STOPWORDS = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "over",
  "after",
  "amid",
  "says",
  "said",
  "will",
  "have",
  "has",
  "been",
  "were",
  "are",
  "was",
  "new",
  "news",
  "more",
  "than",
  "about",
  "against",
  "between",
  "under",
  "how",
  "why",
  "what",
  "when",
  "where",
  "who"
]);
var CREDIBLE_RWANDA_DOMAINS = [
  "newtimes.co.rw",
  "ktpress.rw",
  "igihe.com",
  "igihe.rw",
  "rba.co.rw",
  "taarifa.rw",
  "kigalitoday.com",
  "rwandaeye.com",
  "gov.rw",
  "rdb.rw",
  "rwandair.com",
  "ferwafa.rw",
  "ferwaba.rw",
  "bnr.rw",
  "rra.gov.rw",
  "irembo.gov.rw",
  "kigali.gov.rw"
];
var RWANDA_PRIMARY_TERMS = /\b(rwanda|rwandan|rwandans|kigali)\b/i;
var RWANDA_ENTITY_TERMS = /\b(amavubi|apr fc|rayon sports|kiyovu sports|mukura victory|police fc|ferwafa|ferwaba|tour du rwanda|bk arena|visit rwanda|rwandair|irembo|kwita izina|umuganda|paul kagame|kagame|rpf-inkotanyi|nyungwe|volcanoes national park|lake kivu|rubavu|musanze|huye|bugesera|rwamagana|nyamagabe|muhanga|nyanza|karongi|rusizi|gicumbi|kayonza|bank of kigali|mtn rwanda|airtel rwanda|patriots bbc|reg bbc|kigali peace marathon)\b/i;
var SPORTS_TERMS = /\b(football|soccer|premier league|champions league|europa league|la liga|serie a|bundesliga|ligue 1|uefa|fifa|caf|afcon|african cup|basketball|nba|basketball africa league|bal|athletics|marathon|track and field|cycling|tour du rwanda|tour de france|rugby|tennis|wimbledon|us open|french open|australian open|olympics|olympic|paralympic|world cup|amavubi|apr fc|rayon sports|ferwafa|ferwaba|coach|manager|striker|midfielder|goalkeeper|playoff|playoffs|tournament|championship|grand prix|formula 1|f1|medal|stadium|athlete|matchday|transfer|referee|bk arena)\b/i;
var ENTERTAINMENT_TERMS = /\b(music|album|single|concert|festival|grammy|grammys|bet awards|afrobeats|amapiano|film|movie|cinema|box office|netflix|hollywood|nollywood|tv show|television|series|celebrity|actor|actress|singer|rapper|musician|artist|comedian|comedy|fashion|red carpet|culture|cultural|art exhibition|soundtrack|entertainment|kigali jazz|trace awards|broadway)\b/i;
var POLITICS_TERMS = /\b(politics|political|government|parliament|senate|cabinet|minister|ministry|president|presidential|prime minister|election|elections|ballot|vote|voting|diplomacy|diplomat|ambassador|treaty|united nations|un security council|african union|east african community|eac|summit|geopolitics|geopolitical|sanctions|foreign policy|legislation|bill passed|constitutional|governance|bilateral|ceasefire|state department|white house|kremlin|european union)\b/i;
var BUSINESS_TECH_TERMS = /\b(business|economy|economic|gdp|inflation|central bank|bnr|fintech|startup|startups|artificial intelligence|software|technology|tech|telecom|investment|investor|investors|trade|export|import|market|stock|stocks|bank|banking|energy|solar|infrastructure|aviation|rwandair|tourism|rdb|finance|financial|venture capital|cryptocurrency|semiconductor|cloud computing|cybersecurity)\b/i;
var RUMOR_OR_CLICKBAIT_TERMS = /\b(unconfirmed|rumor|rumours|rumors|you won't believe|shocking secret|viral claim|unverified claim|gossip says|anonymous tip)\b/i;
var SENSITIVE_ALLEGATION_TERMS = /\b(alleged|allegedly|accused|scandal|corruption|bribery|coup|fraud|indicted|arrested|sanctioned|impeachment|embezzlement|whistleblower)\b/i;
function normalizeEditorialWeights(raw) {
  const input = raw ?? {};
  const values = {
    sports: Math.max(0, Number(input.sports ?? DEFAULT_EDITORIAL_WEIGHTS.sports)),
    entertainment: Math.max(0, Number(input.entertainment ?? DEFAULT_EDITORIAL_WEIGHTS.entertainment)),
    politics: Math.max(0, Number(input.politics ?? DEFAULT_EDITORIAL_WEIGHTS.politics)),
    business_tech: Math.max(0, Number(input.business_tech ?? DEFAULT_EDITORIAL_WEIGHTS.business_tech)),
    other: Math.max(0, Number(input.other ?? DEFAULT_EDITORIAL_WEIGHTS.other))
  };
  for (const key of EDITORIAL_CATEGORY_ORDER) {
    if (!Number.isFinite(values[key])) {
      values[key] = DEFAULT_EDITORIAL_WEIGHTS[key];
    }
  }
  const sum = values.sports + values.entertainment + values.politics + values.business_tech + values.other;
  if (sum <= 0) {
    return { ...DEFAULT_EDITORIAL_WEIGHTS };
  }
  if (Math.abs(sum - 100) < 1e-3) {
    return {
      sports: Math.round(values.sports),
      entertainment: Math.round(values.entertainment),
      politics: Math.round(values.politics),
      business_tech: Math.round(values.business_tech),
      other: Math.round(values.other)
    };
  }
  const scaled = EDITORIAL_CATEGORY_ORDER.map((k) => ({
    key: k,
    exact: values[k] / sum * 100,
    floor: Math.floor(values[k] / sum * 100)
  }));
  let remainder = 100 - scaled.reduce((acc, item) => acc + item.floor, 0);
  const byFraction = [...scaled].sort((a, b) => b.exact - b.floor - (a.exact - a.floor));
  const out = { ...DEFAULT_EDITORIAL_WEIGHTS };
  for (const item of scaled) {
    out[item.key] = item.floor;
  }
  for (const item of byFraction) {
    if (remainder <= 0) break;
    out[item.key] += 1;
    remainder -= 1;
  }
  return out;
}
function normalizeUrlForDedup(rawUrl) {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const keepParams = new URLSearchParams();
    for (const [key, value] of parsed.searchParams.entries()) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower)) {
        continue;
      }
      keepParams.append(key, value);
    }
    keepParams.sort();
    const qs = keepParams.toString();
    const cleanPath = parsed.pathname.replace(/\/+$/, "") || "/";
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return `${parsed.protocol.toLowerCase()}//${host}${cleanPath}${qs ? `?${qs}` : ""}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, "");
  }
}
function normalizeHeadlineForDedup(title) {
  const withoutSuffix = (title || "").replace(/\s+[|\-–—]\s+[^|\-–—]{2,40}$/, "").toLowerCase();
  return withoutSuffix.replace(/['’"`]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function extractHeadlineTokens(title) {
  const norm = normalizeHeadlineForDedup(title);
  const tokens = norm.split(" ").map((t) => t.trim()).filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}
function areHeadlinesSubstantiallyIdentical(titleA, titleB) {
  const normA = normalizeHeadlineForDedup(titleA);
  const normB = normalizeHeadlineForDedup(titleB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const tokensA = extractHeadlineTokens(titleA);
  const tokensB = extractHeadlineTokens(titleB);
  if (tokensA.size < 3 || tokensB.size < 3) {
    return false;
  }
  let intersection = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const minSize = Math.min(tokensA.size, tokensB.size);
  const containment = minSize > 0 ? intersection / minSize : 0;
  return jaccard >= 0.72 || minSize >= 4 && containment >= 0.85;
}
function extractSummaryTokens(text) {
  const norm = (text || "").toLowerCase().replace(/https?:\/\/\S+/g, " ").replace(/['’"`]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!norm) return /* @__PURE__ */ new Set();
  const tokens = norm.split(" ").map((t) => t.trim()).filter((t) => t.length >= 4 && !STOPWORDS.has(t));
  return new Set(tokens);
}
function computeTokenJaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const tok of a) {
    if (b.has(tok)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}
var DEVELOPING_UPDATE_RE = /\b(update|updated|latest|live updates?|breaking update|developing story|new developments?)\b/i;
function isDevelopingStoryUpdate(candidateTitle, candidateSummary, existingTitle, existingSummary) {
  if (!DEVELOPING_UPDATE_RE.test(candidateTitle) || DEVELOPING_UPDATE_RE.test(existingTitle)) {
    return false;
  }
  const candSummaryTokens = extractSummaryTokens(candidateSummary);
  const existSummaryTokens = extractSummaryTokens(existingSummary);
  if (candSummaryTokens.size < 5) return false;
  let novelTokens = 0;
  for (const tok of candSummaryTokens) {
    if (!existSummaryTokens.has(tok)) novelTokens += 1;
  }
  const summaryJaccard = computeTokenJaccard(candSummaryTokens, existSummaryTokens);
  return novelTokens >= 4 && summaryJaccard < 0.55;
}
function areStoriesSubstantiallySimilar(candidate, existing) {
  const headlineMatch = areHeadlinesSubstantiallyIdentical(candidate.title, existing.title);
  if (headlineMatch) {
    if (isDevelopingStoryUpdate(
      candidate.title,
      candidate.summary || "",
      existing.title,
      existing.summary || ""
    )) {
      return false;
    }
    return true;
  }
  const candHeadlineTokens = extractHeadlineTokens(candidate.title);
  const existHeadlineTokens = extractHeadlineTokens(existing.title);
  const headlineJaccard = computeTokenJaccard(candHeadlineTokens, existHeadlineTokens);
  const candSummaryTokens = extractSummaryTokens(candidate.summary || "");
  const existSummaryTokens = extractSummaryTokens(existing.summary || "");
  if (candSummaryTokens.size >= 6 && existSummaryTokens.size >= 6) {
    const summaryJaccard = computeTokenJaccard(candSummaryTokens, existSummaryTokens);
    if (summaryJaccard >= 0.65 && headlineJaccard >= 0.4) {
      return true;
    }
  }
  return false;
}
function extractDomainHost(rawUrl) {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}
function classifyRwandaRelevance(article) {
  const title = (article.title || "").trim();
  const summary = (article.summary || "").trim();
  const region = (article.region || "").trim().toLowerCase();
  const category = (article.category || "").trim().toLowerCase();
  const publisher = (article.publisherName || article.publisher_name || "").trim().toLowerCase();
  const originalHost = extractDomainHost(article.originalUrl || article.original_url || "");
  const articleHost = extractDomainHost(article.articleUrl || article.article_url || "");
  let score = 0;
  const reasons = [];
  if (region === "rwanda" || region.includes("rwanda")) {
    score += 45;
    reasons.push("region=Rwanda");
  }
  if (category.includes("rwanda")) {
    score += 35;
    reasons.push("category=Rwanda");
  }
  const matchesCredibleDomain = CREDIBLE_RWANDA_DOMAINS.some(
    (dom) => originalHost === dom || originalHost.endsWith(`.${dom}`) || articleHost === dom || articleHost.endsWith(`.${dom}`)
  );
  if (matchesCredibleDomain) {
    score += 50;
    reasons.push(`domain=${originalHost || articleHost}`);
  }
  if (publisher.includes("new times") || publisher.includes("kt press") || publisher.includes("igihe") || publisher.includes("rba") || publisher.includes("taarifa") || publisher.includes("kigali today")) {
    score += 45;
    reasons.push("credible-rwanda-publisher");
  }
  if (RWANDA_PRIMARY_TERMS.test(title)) {
    score += 50;
    reasons.push("title-mentions-rwanda-or-kigali");
  } else if (RWANDA_PRIMARY_TERMS.test(summary)) {
    score += 35;
    reasons.push("summary-mentions-rwanda-or-kigali");
  }
  if (RWANDA_ENTITY_TERMS.test(title)) {
    score += 45;
    reasons.push("title-mentions-rwanda-entity");
  } else if (RWANDA_ENTITY_TERMS.test(summary)) {
    score += 30;
    reasons.push("summary-mentions-rwanda-entity");
  }
  const confidence = Math.min(100, score);
  return {
    isRwanda: confidence >= 45,
    confidence,
    reason: reasons.length > 0 ? reasons.join(", ") : "international-or-non-rwanda"
  };
}
function classifyEditorialCategory(article) {
  const rawCategory = (article.category || "").trim().toLowerCase();
  const title = (article.title || "").trim();
  const summary = (article.summary || "").trim();
  const combined = `${title} ${summary}`;
  if (/\b(sport|sports|football|soccer|basketball|athletics|cycling|rugby|tennis)\b/.test(rawCategory)) {
    return "sports";
  }
  if (/\b(entertainment|music|film|movies|celebrity|arts|culture|fashion|showbiz)\b/.test(rawCategory)) {
    return "entertainment";
  }
  if (/\b(politic|politics|governance|diplomacy|government|policy|world politics|elections)\b/.test(rawCategory)) {
    return "politics";
  }
  if (/\b(business|economy|finance|tech|technology|fintech|markets|trade|innovation|infrastructure)\b/.test(rawCategory)) {
    return "business_tech";
  }
  const countMatches = (re, text) => {
    const globalRe = new RegExp(re.source, "gi");
    return text.match(globalRe)?.length ?? 0;
  };
  const scores = {
    sports: countMatches(SPORTS_TERMS, title) * 2 + countMatches(SPORTS_TERMS, summary),
    entertainment: countMatches(ENTERTAINMENT_TERMS, title) * 2 + countMatches(ENTERTAINMENT_TERMS, summary),
    politics: countMatches(POLITICS_TERMS, title) * 2 + countMatches(POLITICS_TERMS, summary),
    business_tech: countMatches(BUSINESS_TECH_TERMS, title) * 2 + countMatches(BUSINESS_TECH_TERMS, summary),
    other: 0
  };
  let bestCategory = "other";
  let bestScore = 0;
  for (const cat of ["sports", "entertainment", "politics", "business_tech"]) {
    if (scores[cat] > bestScore) {
      bestScore = scores[cat];
      bestCategory = cat;
    }
  }
  if (bestCategory === "other" && combined.trim()) {
    if (SPORTS_TERMS.test(combined)) return "sports";
    if (ENTERTAINMENT_TERMS.test(combined)) return "entertainment";
    if (POLITICS_TERMS.test(combined)) return "politics";
    if (BUSINESS_TECH_TERMS.test(combined)) return "business_tech";
  }
  return bestCategory;
}
function evaluateEditorialFactuality(article, editorialCategory) {
  const title = (article.title || "").trim();
  const summary = (article.summary || "").trim();
  const articleUrl = (article.articleUrl || article.article_url || "").trim();
  const originalUrl = (article.originalUrl || article.original_url || "").trim();
  const publisher = (article.publisherName || article.publisher_name || "").trim();
  if (title.length < 10) {
    return { passed: false, requiresManualReview: true, reason: "Headline too short for newsroom quality." };
  }
  if (!/^https?:\/\//i.test(articleUrl) && !/^https?:\/\//i.test(originalUrl)) {
    return { passed: false, requiresManualReview: true, reason: "Missing valid canonical source URL." };
  }
  const combined = `${title} ${summary}`;
  const hasRumorMarker = RUMOR_OR_CLICKBAIT_TERMS.test(combined);
  const hasSensitiveAllegation = SENSITIVE_ALLEGATION_TERMS.test(combined);
  const hasAttribution = Boolean(publisher) || Boolean(originalUrl) || /\b(according to|said|announced|confirmed|reported|statement)\b/i.test(summary);
  const letters = title.replace(/[^a-zA-Z]/g, "");
  const upperLetters = letters.replace(/[^A-Z]/g, "");
  const excessiveAllCaps = letters.length >= 12 && upperLetters.length / letters.length > 0.65;
  if (hasRumorMarker || excessiveAllCaps) {
    return {
      passed: false,
      requiresManualReview: true,
      reason: "Held for manual editorial verification: headline/summary contains unverified or sensationalist phrasing."
    };
  }
  if (editorialCategory === "politics" || hasSensitiveAllegation) {
    if (!hasAttribution || summary.length < 25) {
      return {
        passed: false,
        requiresManualReview: true,
        reason: "Sensitive/political story lacks clear source attribution or corroborating summary; requires manual editorial review."
      };
    }
  }
  return {
    passed: true,
    requiresManualReview: false,
    reason: "Verified publisher attribution, canonical URL, and editorial factuality check passed."
  };
}
async function computeEditorialCoverageMetrics(db, referenceNow, config) {
  const cutoff24hIso = new Date(referenceNow.getTime() - 24 * 60 * 60 * 1e3).toISOString();
  const referenceIso = referenceNow.toISOString();
  const todayInZone = getZonedDateAndTimeParts(referenceNow, config.timezone).date;
  const publishedRows = await db.query(
    `SELECT editorial_category, is_rwanda
     FROM posts
     WHERE status = 'published'
       AND published_at IS NOT NULL
       AND published_at >= ?
       AND published_at <= ?`,
    [cutoff24hIso, referenceIso]
  );
  const totalPublished = publishedRows.length;
  let rwandaPublished = 0;
  const categoryCounts = {
    sports: 0,
    entertainment: 0,
    politics: 0,
    business_tech: 0,
    other: 0
  };
  for (const row of publishedRows) {
    if (Boolean(row.is_rwanda)) {
      rwandaPublished += 1;
    }
    const rawCat = String(row.editorial_category || "other");
    if (rawCat in categoryCounts) {
      categoryCounts[rawCat] += 1;
    } else {
      categoryCounts.other += 1;
    }
  }
  const plannedRows = await db.query(
    `SELECT p.is_rwanda, s.status
     FROM auto_publish_slots s
     JOIN posts p ON p.id = s.post_id
     WHERE s.schedule_date = ?
       AND s.status IN ('scheduled', 'pending_approval', 'published')`,
    [todayInZone]
  );
  const plannedTotalToday = plannedRows.length;
  const plannedRwandaToday = plannedRows.filter((r) => Boolean(r.is_rwanda)).length;
  const targetPercentage = Math.min(Math.max(config.rwandaMinimumShare ?? 30, 0), 100);
  const percentage = totalPublished > 0 ? Math.round(rwandaPublished / totalPublished * 1e3) / 10 : 0;
  const requiredCount = totalPublished > 0 ? Math.ceil(totalPublished * targetPercentage / 100) : 0;
  const shortfallCount = Math.max(0, requiredCount - rwandaPublished);
  const onTarget = totalPublished > 0 ? percentage >= targetPercentage : true;
  const weights = normalizeEditorialWeights(config.editorialWeights);
  const topicDistribution = EDITORIAL_CATEGORY_ORDER.map((cat) => {
    const cnt = categoryCounts[cat];
    return {
      category: cat,
      label: EDITORIAL_CATEGORY_LABELS[cat],
      targetPercentage: weights[cat],
      publishedCount: cnt,
      actualPercentage: totalPublished > 0 ? Math.round(cnt / totalPublished * 1e3) / 10 : 0
    };
  });
  return {
    rwandaCoverage: {
      windowHours: 24,
      targetPercentage,
      totalPublished,
      rwandaPublished,
      percentage,
      shortfallCount,
      onTarget,
      plannedRwandaToday,
      plannedTotalToday
    },
    topicDistribution
  };
}
function isArticleDuplicateInCooldown(candidate, recentPosts, usedNormalizedUrlsInRun, usedTitlesInRun) {
  const candArticleUrl = normalizeUrlForDedup(candidate.article_url);
  const candOrigUrl = normalizeUrlForDedup(candidate.original_url || "");
  if (candArticleUrl && usedNormalizedUrlsInRun.has(candArticleUrl)) return true;
  if (candOrigUrl && usedNormalizedUrlsInRun.has(candOrigUrl)) return true;
  for (const usedEntry of usedTitlesInRun) {
    const existing = typeof usedEntry === "string" ? { title: usedEntry } : usedEntry;
    if (areStoriesSubstantiallySimilar({ title: candidate.title, summary: candidate.summary }, existing)) {
      return true;
    }
  }
  for (const post of recentPosts) {
    const postUrl = normalizeUrlForDedup(post.article_url);
    if (postUrl && (postUrl === candArticleUrl || candOrigUrl && postUrl === candOrigUrl)) {
      return true;
    }
    const existingTitle = post.article_title || post.title;
    if (existingTitle && areStoriesSubstantiallySimilar(
      { title: candidate.title, summary: candidate.summary },
      { title: existingTitle, summary: post.article_summary || "" }
    )) {
      return true;
    }
  }
  return false;
}
function scoreEditorialCandidate(params) {
  let score = 0;
  if (params.isRwanda) {
    score += params.needsRwandaBoost ? 1e3 : 80;
    score += Math.min(40, Math.round(params.rwandaConfidence * 0.4));
  }
  const targetShare = params.weights[params.editorialCategory] / 100;
  const currentShare = params.categoryShares[params.editorialCategory] ?? 0;
  const deficit = Math.max(-0.5, targetShare - currentShare);
  score += deficit * 300;
  const basePriority = {
    sports: 90,
    entertainment: 70,
    politics: 50,
    business_tech: 35,
    other: 15
  };
  score += basePriority[params.editorialCategory] + params.weights[params.editorialCategory];
  const publishedMs = params.article.published_at ? new Date(params.article.published_at).getTime() : params.article.fetched_at ? new Date(params.article.fetched_at).getTime() : params.referenceDate.getTime();
  if (Number.isFinite(publishedMs)) {
    const ageHours = Math.max(0, (params.referenceDate.getTime() - publishedMs) / 36e5);
    score += Math.max(-60, 48 - ageHours * 1.5);
  }
  if ((params.article.summary || "").trim().length >= 30) score += 12;
  if ((params.article.image_url || "").trim().startsWith("https://")) score += 10;
  return score;
}

// server/ai.ts
var TOPIC_STOPWORDS = /* @__PURE__ */ new Set([
  "about",
  "after",
  "again",
  "against",
  "all",
  "also",
  "amid",
  "among",
  "and",
  "another",
  "are",
  "around",
  "because",
  "been",
  "before",
  "being",
  "between",
  "both",
  "brief",
  "could",
  "daily",
  "during",
  "each",
  "first",
  "from",
  "full",
  "have",
  "here",
  "into",
  "just",
  "like",
  "make",
  "many",
  "more",
  "most",
  "much",
  "must",
  "news",
  "next",
  "only",
  "other",
  "our",
  "over",
  "people",
  "read",
  "report",
  "reported",
  "said",
  "says",
  "should",
  "some",
  "story",
  "such",
  "than",
  "that",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "today",
  "under",
  "update",
  "using",
  "very",
  "want",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "would",
  "your"
]);
var CATEGORY_HASHTAGS = {
  sports: ["Sports", "AfricaSports"],
  entertainment: ["Entertainment", "Culture"],
  politics: ["Politics", "Governance"],
  business_tech: ["Business", "Innovation"],
  other: ["NewsPlus", "Headlines"]
};
var TONE_LEAD_IN = {
  executive: {
    linkedin: "Executive Brief:",
    facebook: "Key Briefing:",
    instagram: "Executive Snapshot",
    youtube: "Executive News Brief",
    tiktok: "Briefing"
  },
  breaking: {
    linkedin: "Developing Dispatch:",
    facebook: "Breaking Update:",
    instagram: "Developing Update",
    youtube: "Breaking Report",
    tiktok: "Breaking"
  },
  analytical: {
    linkedin: "Editorial Analysis:",
    facebook: "Closer Look:",
    instagram: "Editorial Insight",
    youtube: "Analytical Report",
    tiktok: "Explainer"
  },
  editorial: {
    linkedin: "",
    facebook: "",
    instagram: "",
    youtube: "",
    tiktok: ""
  }
};
function resolveToneKey(rawTone) {
  const t = (rawTone || "").toLowerCase();
  if (t.includes("break")) return "breaking";
  if (t.includes("exec") || t.includes("policy")) return "executive";
  if (t.includes("analy") || t.includes("thought")) return "analytical";
  return "editorial";
}
function cleanText(raw) {
  return raw.replace(/\s+/g, " ").trim();
}
function extractDeterministicHashtags(params) {
  const maxTags = Math.min(Math.max(params.maxTags ?? 5, 1), 8);
  const editorialCat = classifyEditorialCategory({
    title: params.title,
    summary: params.content,
    category: params.category
  });
  const rwanda = classifyRwandaRelevance({
    title: params.title,
    summary: params.content,
    category: params.category,
    region: params.region
  });
  const tags = ["NewsPlus"];
  if (rwanda.isRwanda) {
    tags.push("Rwanda", "Kigali");
  }
  for (const catTag of CATEGORY_HASHTAGS[editorialCat]) {
    tags.push(catTag);
  }
  const sourceText = `${params.title || ""} ${params.content || ""}`;
  const words = sourceText.replace(/https?:\/\/\S+/gi, " ").replace(/[^a-zA-Z0-9\s]/g, " ").split(/\s+/).map((w) => w.trim()).filter((w) => w.length >= 4 && !TOPIC_STOPWORDS.has(w.toLowerCase()));
  for (const word of words) {
    if (normalizeHashtags(tags).length >= maxTags) break;
    const formatted = word.charAt(0).toUpperCase() + word.slice(1);
    tags.push(formatted);
  }
  return normalizeHashtags(tags).slice(0, maxTags);
}
function buildWhyItMatters(category, isRwanda) {
  if (category === "sports") {
    return isRwanda ? "Why it matters: Highlights competitive momentum, fan engagement, and talent development across Rwandan sports." : "Why it matters: Major fixtures and tournament milestones continue to draw strong regional interest.";
  }
  if (category === "entertainment") {
    return isRwanda ? "Why it matters: Spotlights Rwanda\u2019s expanding creative sector, artists, and cultural events." : "Why it matters: Reflects leading developments across regional and global arts and culture.";
  }
  if (category === "politics") {
    return isRwanda ? "Why it matters: Tracks policy execution, public institutions, and regional diplomacy involving Rwanda." : "Why it matters: Policy decisions and diplomatic talks directly shape regional governance and stability.";
  }
  if (category === "business_tech") {
    return isRwanda ? "Why it matters: Signals investment, digital innovation, and private-sector growth across Rwanda." : "Why it matters: Market and technology shifts carry direct implications for founders, trade, and capital.";
  }
  return isRwanda ? "Why it matters: Verified public-interest reporting from across Rwanda." : "Why it matters: Concise reporting curated by the News+ editorial desk.";
}
async function generatePlatformDraftFromArticle(params) {
  const spec = getPlatformSpec(params.platform);
  const title = cleanText(params.title || "News+ Update");
  const summary = cleanText(params.summary || "");
  const publisher = cleanText(params.publisherName || "News+");
  const toneKey = resolveToneKey(params.tone);
  const lead = TONE_LEAD_IN[toneKey][params.platform];
  const editorialCat = classifyEditorialCategory({
    title,
    summary,
    category: params.category
  });
  const rwanda = classifyRwandaRelevance({
    title,
    summary,
    category: params.category,
    region: params.region,
    publisherName: publisher,
    articleUrl: params.articleUrl
  });
  const hashtags = extractDeterministicHashtags({
    title,
    content: summary,
    category: params.category,
    region: params.region,
    maxTags: params.platform === "instagram" ? 7 : 5
  });
  const parsedPubDate = params.publishedAt ? new Date(params.publishedAt) : null;
  const dateLabel = parsedPubDate && !Number.isNaN(parsedPubDate.getTime()) ? parsedPubDate.toISOString().slice(0, 10) : "";
  const headlineLine = lead ? `${lead} ${title}` : title;
  const trimmedTitle = headlineLine.slice(0, spec.maxTitleLength);
  if (params.platform === "instagram") {
    const bodyParts = [
      headlineLine,
      summary || `Verified coverage reported by ${publisher}.`,
      `Reported via ${publisher}. Full coverage on News+ (newsplus.ink).`
    ];
    return {
      title: trimmedTitle,
      content: bodyParts.filter(Boolean).join("\n\n").slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  if (params.platform === "tiktok") {
    const hook = summary ? `${headlineLine}

${summary}` : headlineLine;
    return {
      title: trimmedTitle,
      content: `${hook}

Follow for verified updates from News+.`.slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  if (params.platform === "youtube") {
    const parts2 = [
      headlineLine,
      summary || `Verified report via ${publisher}.`,
      params.articleUrl ? `Read full story on News+: ${params.articleUrl}` : ""
    ].filter(Boolean);
    return {
      title: trimmedTitle,
      content: parts2.join("\n\n").slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  if (params.platform === "facebook") {
    const parts2 = [
      headlineLine,
      summary || `Latest coverage from ${publisher}.`,
      params.articleUrl ? `Read full coverage on News+: ${params.articleUrl}` : ""
    ].filter(Boolean);
    return {
      title: trimmedTitle,
      content: parts2.join("\n\n").slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  const catLabel = EDITORIAL_CATEGORY_LABELS[editorialCat];
  const attributionLine = `Source context: Reported by ${publisher}${dateLabel ? ` (${dateLabel})` : ""} \xB7 ${catLabel}${rwanda.isRwanda ? " \xB7 Rwanda" : params.region ? ` \xB7 ${params.region}` : ""}.`;
  const whyLine = buildWhyItMatters(editorialCat, rwanda.isRwanda);
  const parts = [
    headlineLine,
    summary || `Verified coverage from ${publisher} now available on News+.`,
    attributionLine,
    whyLine,
    params.articleUrl ? `Read the full report on News+: ${params.articleUrl}` : ""
  ].filter(Boolean);
  return {
    title: trimmedTitle,
    content: parts.join("\n\n").slice(0, spec.maxCaptionLength),
    hashtags
  };
}
async function generateMultiPlatformArticleDrafts(params) {
  const result = {};
  for (const platform of params.platforms) {
    result[platform] = await generatePlatformDraftFromArticle({
      platform,
      title: params.title,
      summary: params.summary,
      articleUrl: params.articleUrl,
      category: params.category,
      region: params.region,
      publisherName: params.publisherName,
      publishedAt: params.publishedAt,
      tone: params.tone
    });
  }
  return result;
}

// server/newsplus.ts
import crypto4 from "node:crypto";
function getNewsPlusBaseUrl() {
  return getEffectiveNewsPlusBaseUrl();
}
function decodeHtmlEntities(input) {
  return input.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10))).replace(/\s+/g, " ").trim();
}
function stripXmlHtml(raw) {
  const withoutCdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1");
  const withoutTags = withoutCdata.replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(withoutTags);
}
function extractXmlTag(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = re.exec(block);
  return match ? stripXmlHtml(match[1]) : "";
}
function extractRssImage(block) {
  const mediaMatch = /<(?:media:content|media:thumbnail|enclosure)\b[^>]*url=["'](https?:\/\/[^"']+)["']/i.exec(block);
  if (mediaMatch?.[1]) return mediaMatch[1].trim();
  const imgMatch = /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i.exec(block);
  return imgMatch?.[1] ? imgMatch[1].trim() : "";
}
function parseRssOrAtomFeed(xml, feed) {
  const items = [];
  const rssMatches = Array.from(xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));
  const atomMatches = rssMatches.length === 0 ? Array.from(xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) : [];
  for (const m of rssMatches.slice(0, 20)) {
    const block = m[1];
    const title = extractXmlTag(block, "title");
    const link = extractXmlTag(block, "link") || extractXmlTag(block, "guid");
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const guid = extractXmlTag(block, "guid") || link;
    const desc = extractXmlTag(block, "description") || extractXmlTag(block, "content:encoded") || "";
    const pubDateRaw = extractXmlTag(block, "pubDate") || extractXmlTag(block, "dc:date");
    const parsedPub = pubDateRaw ? new Date(pubDateRaw) : /* @__PURE__ */ new Date();
    const publishedAt = Number.isNaN(parsedPub.getTime()) ? (/* @__PURE__ */ new Date()).toISOString() : parsedPub.toISOString();
    const category = extractXmlTag(block, "category") || feed.defaultCategory || "News";
    const hash = crypto4.createHash("sha1").update(`${feed.id}:${guid}`).digest("hex").slice(0, 16);
    items.push({
      externalId: `rss-${hash}`,
      title,
      articleUrl: link,
      originalUrl: link,
      summary: desc.slice(0, 420),
      imageUrl: extractRssImage(block),
      category,
      region: feed.defaultRegion || "Global",
      publisherName: feed.name || "RSS Feed",
      publishedAt
    });
  }
  for (const m of atomMatches.slice(0, 20)) {
    const block = m[1];
    const title = extractXmlTag(block, "title");
    const linkAttr = /<link\b[^>]*href=["'](https?:\/\/[^"']+)["']/i.exec(block)?.[1] || "";
    const link = linkAttr || extractXmlTag(block, "id");
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const entryId = extractXmlTag(block, "id") || link;
    const summary = extractXmlTag(block, "summary") || extractXmlTag(block, "content") || "";
    const updatedRaw = extractXmlTag(block, "published") || extractXmlTag(block, "updated");
    const parsedPub = updatedRaw ? new Date(updatedRaw) : /* @__PURE__ */ new Date();
    const publishedAt = Number.isNaN(parsedPub.getTime()) ? (/* @__PURE__ */ new Date()).toISOString() : parsedPub.toISOString();
    const hash = crypto4.createHash("sha1").update(`${feed.id}:${entryId}`).digest("hex").slice(0, 16);
    items.push({
      externalId: `atom-${hash}`,
      title,
      articleUrl: link,
      originalUrl: link,
      summary: summary.slice(0, 420),
      imageUrl: extractRssImage(block),
      category: feed.defaultCategory || "News",
      region: feed.defaultRegion || "Global",
      publisherName: feed.name || "RSS Feed",
      publishedAt
    });
  }
  return items;
}
async function upsertClassifiedArticle(db, item) {
  const editorialCategory = classifyEditorialCategory(item);
  const rwandaMatch = classifyRwandaRelevance(item);
  const normalizedUrl = normalizeUrlForDedup(item.originalUrl || item.articleUrl);
  const normalizedTitle = normalizeHeadlineForDedup(item.title);
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const existing = await db.get(
    "SELECT id FROM news_articles WHERE external_id = ?",
    [item.externalId]
  );
  if (existing) {
    await db.run(
      `UPDATE news_articles
       SET title = ?, article_url = ?, original_url = ?, summary = ?, image_url = ?,
           category = ?, region = ?, publisher_name = ?, published_at = ?, fetched_at = ?,
           editorial_category = ?, is_rwanda = ?, rwanda_confidence = ?,
           normalized_url = ?, normalized_title = ?
       WHERE id = ?`,
      [
        item.title,
        item.articleUrl,
        item.originalUrl,
        item.summary,
        item.imageUrl,
        item.category,
        item.region,
        item.publisherName,
        item.publishedAt,
        nowIso,
        editorialCategory,
        rwandaMatch.isRwanda,
        rwandaMatch.confidence,
        normalizedUrl,
        normalizedTitle,
        existing.id
      ]
    );
    return "updated";
  }
  await db.run(
    `INSERT INTO news_articles (
       id, external_id, title, article_url, original_url, summary, image_url,
       category, region, publisher_name, published_at, fetched_at, status,
       editorial_category, is_rwanda, rwanda_confidence, normalized_url, normalized_title
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?)`,
    [
      crypto4.randomUUID(),
      item.externalId,
      item.title,
      item.articleUrl,
      item.originalUrl,
      item.summary,
      item.imageUrl,
      item.category,
      item.region,
      item.publisherName,
      item.publishedAt,
      nowIso,
      editorialCategory,
      rwandaMatch.isRwanda,
      rwandaMatch.confidence,
      normalizedUrl,
      normalizedTitle
    ]
  );
  return "inserted";
}
async function syncNewsPlusArticles(limit = 25, overrideFeeds) {
  const baseUrl = getNewsPlusBaseUrl();
  const endpoint = `${baseUrl}/api/articles?limit=${Math.min(Math.max(limit, 1), 50)}`;
  const resp = await fetch(endpoint, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12e3)
  });
  if (!resp.ok) {
    throw new Error(`News+ API responded with HTTP ${resp.status}`);
  }
  const payload = await resp.json();
  const rawArticles = Array.isArray(payload.articles) ? payload.articles : [];
  const db = await getDb();
  let fetched = rawArticles.length;
  let inserted = 0;
  let updated = 0;
  for (const raw of rawArticles) {
    if (!raw.id || !raw.title) continue;
    const articleUrl = `${baseUrl}/article/${encodeURIComponent(raw.id)}`;
    const cleanTitle = decodeHtmlEntities(raw.title);
    const summary = decodeHtmlEntities(raw.summaryMedium || raw.summaryShort || raw.summaryDetailed || "").slice(0, 600);
    const imageUrl = (raw.featuredImage || "").trim();
    const category = (raw.category || "News").trim();
    const region = (raw.region || "Global").trim();
    const publisherName = (raw.mainPublisher?.name || "News+").trim();
    const parsedPub = raw.publishedAt ? new Date(raw.publishedAt) : null;
    const publishedAt = parsedPub && !Number.isNaN(parsedPub.getTime()) ? parsedPub.toISOString() : (/* @__PURE__ */ new Date()).toISOString();
    const outcome = await upsertClassifiedArticle(db, {
      externalId: raw.id,
      title: cleanTitle,
      articleUrl,
      originalUrl: raw.originalUrl || "",
      summary,
      imageUrl,
      category,
      region,
      publisherName,
      publishedAt
    });
    if (outcome === "inserted") inserted += 1;
    else updated += 1;
  }
  let feeds = overrideFeeds ?? [];
  if (!overrideFeeds) {
    try {
      const cfgRow = await db.get(
        `SELECT approved_rss_feeds_json FROM auto_publish_config WHERE id = 'default'`
      );
      const parsed = JSON.parse(String(cfgRow?.approved_rss_feeds_json || "[]"));
      if (Array.isArray(parsed)) feeds = parsed;
    } catch {
      feeds = [];
    }
  }
  for (const feed of feeds) {
    if (!feed?.enabled || !feed.url) continue;
    try {
      validateExternalHttpUrl(feed.url);
      const rssResp = await fetch(feed.url, {
        headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
        signal: AbortSignal.timeout(1e4)
      });
      if (!rssResp.ok) continue;
      const xml = await rssResp.text();
      const parsedItems = parseRssOrAtomFeed(xml, feed);
      fetched += parsedItems.length;
      for (const rssItem of parsedItems) {
        const outcome = await upsertClassifiedArticle(db, rssItem);
        if (outcome === "inserted") inserted += 1;
        else updated += 1;
      }
    } catch {
    }
  }
  return { fetched, inserted, updated };
}
function buildWhyItMattersLine(editorialCategory, isRwanda) {
  if (isRwanda) {
    switch (editorialCategory) {
      case "sports":
        return "Why it matters: Highlights Rwanda\u2019s growing momentum across competitive sports, athlete development, and international fixtures.";
      case "entertainment":
        return "Why it matters: Reflects the expanding reach of Rwanda\u2019s creative industry and regional cultural exchange.";
      case "politics":
        return "Why it matters: Signals key policy and diplomatic developments shaping governance and regional cooperation in Rwanda.";
      case "business_tech":
        return "Why it matters: Tracks investment, digital innovation, and economic activity influencing Rwanda\u2019s growth trajectory.";
      default:
        return "Why it matters: Provides timely national context for readers following developments across Rwanda.";
    }
  }
  switch (editorialCategory) {
    case "sports":
      return "Why it matters: Key developments for fans and stakeholders tracking major regional and global sporting competitions.";
    case "entertainment":
      return "Why it matters: Captures major shifts across music, cinema, and cultural moments shaping audiences worldwide.";
    case "politics":
      return "Why it matters: Offers important context on policy decisions and international affairs with broader regional impact.";
    case "business_tech":
      return "Why it matters: Points to market, technology, and industry trends influencing global and African economies.";
    default:
      return "Why it matters: Keeps readers informed on consequential developments with verified reporting.";
  }
}
function buildNewsroomFallbackCopy(article, platform) {
  const spec = getPlatformSpec(platform);
  const cleanSummary = article.summary ? article.summary.replace(/\s+/g, " ").trim() : "";
  const editorialCat = article.editorial_category || classifyEditorialCategory(article);
  const isRwanda = article.is_rwanda !== void 0 ? Boolean(article.is_rwanda) : classifyRwandaRelevance(article).isRwanda;
  const publisher = (article.publisher_name || "News+").trim();
  const dateLabel = article.published_at && !Number.isNaN(new Date(article.published_at).getTime()) ? new Date(article.published_at).toISOString().slice(0, 10) : "";
  const categoryTag = editorialCat === "sports" ? "Sports" : editorialCat === "entertainment" ? "Entertainment" : editorialCat === "politics" ? "Politics" : editorialCat === "business_tech" ? "BusinessTech" : article.category || "WorldNews";
  const baseTags = normalizeHashtags([
    "NewsPlus",
    isRwanda ? "Rwanda" : "",
    categoryTag,
    isRwanda ? "Kigali" : article.region || "Africa",
    "Journalism"
  ]).slice(0, platform === "linkedin" ? 6 : spec.maxHashtags);
  if (platform === "instagram") {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Reported via ${publisher}. Read the full report on News+ (newsplus.ink).`,
      hashtags: normalizeHashtags([...baseTags, "NewsUpdate"])
    };
  }
  if (platform === "tiktok") {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Follow for verified updates from News+.`,
      hashtags: normalizeHashtags([...baseTags, "NewsTok"])
    };
  }
  if (platform === "youtube") {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Full story on News+: ${article.article_url}`,
      hashtags: normalizeHashtags([...baseTags, "VideoReport"])
    };
  }
  if (platform === "linkedin") {
    const attributionLine = `Source context: Reported by ${publisher}${dateLabel ? ` (${dateLabel})` : ""} \xB7 ${categoryTag}${isRwanda ? " \xB7 Rwanda" : article.region ? ` \xB7 ${article.region}` : ""}.`;
    const whyLine = buildWhyItMattersLine(editorialCat, isRwanda);
    const parts = [
      article.title,
      cleanSummary || `Verified coverage from ${publisher} now available on News+.`,
      attributionLine,
      whyLine,
      `Read the full report on News+: ${article.article_url}`
    ];
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: parts.join("\n\n"),
      hashtags: baseTags
    };
  }
  return {
    title: article.title.slice(0, spec.maxTitleLength),
    content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Read the full report on News+: ${article.article_url}`,
    hashtags: baseTags
  };
}
async function createDraftFromNewsArticle(params) {
  const platform = params.platform ?? "linkedin";
  const db = await getDb();
  const article = await db.get("SELECT * FROM news_articles WHERE id = ?", [params.articleId]);
  if (!article) {
    throw new Error("News+ article not found");
  }
  let targetAccountId = params.accountId ?? null;
  if (params.accountId === void 0 || params.accountId === null || params.accountId === "") {
    const defaultAcc = await db.get(
      `SELECT id FROM social_accounts WHERE platform = ? AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
      [platform]
    );
    targetAccountId = defaultAcc?.id ?? null;
  }
  const existingPost = targetAccountId ? await db.get(
    `SELECT id, status FROM posts WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' LIMIT 1`,
    [article.id, targetAccountId]
  ) : await db.get(
    `SELECT id, status FROM posts WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' LIMIT 1`,
    [article.id, platform]
  );
  if (existingPost) {
    return { postId: existingPost.id, accountId: targetAccountId, duplicate: true };
  }
  const editorialCategory = article.editorial_category || classifyEditorialCategory(article);
  const isRwanda = article.is_rwanda !== void 0 ? Boolean(article.is_rwanda) : classifyRwandaRelevance(article).isRwanda;
  let title = article.title;
  let content = "";
  let hashtags = [];
  if (params.precomputedCopy) {
    title = params.precomputedCopy.title || article.title;
    content = params.precomputedCopy.content;
    hashtags = normalizeHashtags(params.precomputedCopy.hashtags);
  } else if (params.tone && params.tone !== "editorial") {
    const draft = await generatePlatformDraftFromArticle({
      platform,
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      publishedAt: article.published_at,
      tone: params.tone
    });
    title = draft.title || article.title;
    content = draft.content;
    hashtags = normalizeHashtags(draft.hashtags);
  } else {
    const fallback = buildNewsroomFallbackCopy(article, platform);
    title = fallback.title;
    content = fallback.content;
    hashtags = fallback.hashtags;
  }
  if ((platform === "linkedin" || platform === "facebook" || platform === "youtube") && !content.includes(article.article_url)) {
    content = `${content.trim()}

Read full coverage on News+: ${article.article_url}`;
  }
  const initialMediaUrls = [];
  const initialMediaItems = [];
  if (platform === "instagram" && article.image_url) {
    initialMediaUrls.push(article.image_url);
    initialMediaItems.push({ url: article.image_url, kind: "image" });
  }
  const platformConfig = platform === "youtube" ? { youtubeTitle: title.slice(0, 100), youtubePrivacyStatus: "private" } : platform === "tiktok" ? { tiktokPrivacyLevel: "SELF_ONLY" } : platform === "facebook" ? { facebookPostType: "auto" } : {};
  const postId = crypto4.randomUUID();
  const idempotencyKey = `article-${article.external_id}-${platform}-${targetAccountId || "unassigned"}-${crypto4.randomBytes(6).toString("hex")}`;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, media_items_json,
       platform_config_json, distribution_group_id, article_id,
       article_url, article_title, article_summary, article_image_url,
       account_id, platform, status, ai_generated, approval_required,
       editorial_category, is_rwanda,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      postId,
      title,
      content,
      JSON.stringify(hashtags),
      JSON.stringify(initialMediaUrls),
      JSON.stringify(initialMediaItems),
      JSON.stringify(platformConfig),
      params.distributionGroupId ?? "",
      article.id,
      article.article_url,
      article.title,
      article.summary,
      article.image_url,
      targetAccountId,
      platform,
      false,
      true,
      editorialCategory,
      isRwanda,
      idempotencyKey,
      params.actorEmail,
      now,
      now
    ]
  );
  await db.run(`UPDATE news_articles SET status = 'drafted' WHERE id = ?`, [article.id]);
  await recordAuditLog({
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    action: "article.draft_created",
    resourceType: "post",
    resourceId: postId,
    details: `Article (${platform}${targetAccountId ? `:${targetAccountId}` : ""}): ${article.title}`
  });
  return { postId, accountId: targetAccountId, duplicate: false };
}

// server/scheduler.ts
var VALID_TONES = /* @__PURE__ */ new Set(["editorial", "executive", "breaking", "analytical"]);
function resolveEffectiveSlotTimes(scheduleTimes, dailyTarget, intervalMinutes = 20) {
  const target = Math.min(Math.max(Math.floor(dailyTarget || 72), 1), 144);
  const step = Math.min(Math.max(Math.floor(intervalMinutes || 20), 10), 1440);
  const base = scheduleTimes.length > 0 ? [...scheduleTimes] : [...DEFAULT_AUTO_SCHEDULE_TIMES];
  if (base.length >= target) {
    return base.slice(0, target);
  }
  const existing = new Set(base);
  const [lastH, lastM] = base[base.length - 1].split(":").map(Number);
  let totalMins = lastH * 60 + lastM;
  let guard = 0;
  while (base.length < target && guard < 1500) {
    guard += 1;
    totalMins = (totalMins + (guard > 150 ? 10 : step)) % (24 * 60);
    const hh = String(Math.floor(totalMins / 60)).padStart(2, "0");
    const mm = String(totalMins % 60).padStart(2, "0");
    const cand = `${hh}:${mm}`;
    if (!existing.has(cand)) {
      existing.add(cand);
      base.push(cand);
    }
  }
  return base.sort((a, b) => a.localeCompare(b));
}
function parseApprovedRssFeeds(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item;
    const url = String(obj["url"] || "").trim();
    const name = String(obj["name"] || "").trim() || "RSS Source";
    if (!url) continue;
    try {
      validateExternalHttpUrl(url);
    } catch {
      continue;
    }
    const id = String(obj["id"] || "").trim() || crypto5.randomUUID();
    const defaultCategory = String(obj["defaultCategory"] || "").trim();
    out.push({
      id,
      name,
      url,
      defaultCategory: defaultCategory || void 0,
      defaultRegion: obj["defaultRegion"] ? String(obj["defaultRegion"]).trim() : void 0,
      enabled: obj["enabled"] !== false
    });
  }
  return out;
}
function mapAutoConfigRow(row) {
  let scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  try {
    const parsed = JSON.parse(String(row?.["schedule_times_json"] || "[]"));
    if (Array.isArray(parsed) && parsed.length > 0) {
      scheduleTimes = parsed.map((v) => String(v)).filter((v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v));
    }
  } catch {
    scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  }
  if (scheduleTimes.length === 0) {
    scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  }
  let selectedAccountIds = [];
  try {
    const parsed = JSON.parse(String(row?.["selected_account_ids_json"] || "[]"));
    if (Array.isArray(parsed)) {
      selectedAccountIds = Array.from(new Set(parsed.map((v) => String(v || "").trim()).filter(Boolean)));
    }
  } catch {
    selectedAccountIds = [];
  }
  let editorialWeights = { ...DEFAULT_EDITORIAL_WEIGHTS };
  try {
    const parsedWeights = JSON.parse(String(row?.["editorial_weights_json"] || "{}"));
    editorialWeights = normalizeEditorialWeights(parsedWeights);
  } catch {
    editorialWeights = { ...DEFAULT_EDITORIAL_WEIGHTS };
  }
  const rawTone = String(row?.["tone"] || "editorial");
  const tone = VALID_TONES.has(rawTone) ? rawTone : "editorial";
  const rawMode = String(row?.["approval_mode"] || "automatic");
  const approvalMode = rawMode === "approval_required" ? "approval_required" : "automatic";
  const tz = String(row?.["timezone"] || KIGALI_TIMEZONE);
  return {
    enabled: Boolean(row?.["enabled"]),
    paused: Boolean(row?.["paused"]),
    dailyTarget: Math.min(Math.max(Number(row?.["daily_target"] ?? 72), 1), 144),
    publishIntervalMinutes: Math.min(Math.max(Number(row?.["publish_interval_minutes"] ?? 20), 1), 1440),
    timezone: isValidTimeZone(tz) ? tz : KIGALI_TIMEZONE,
    scheduleTimes,
    selectedAccountIds,
    approvalMode,
    useAi: Boolean(row?.["use_ai"]),
    tone,
    rwandaMinimumShare: Math.min(Math.max(Number(row?.["rwanda_minimum_share"] ?? 30), 0), 100),
    editorialWeights,
    maxCatchupPerRun: Math.min(Math.max(Number(row?.["max_catchup_per_run"] ?? 1), 1), 10),
    catchupMaxAgeMinutes: Math.min(Math.max(Number(row?.["catchup_max_age_minutes"] ?? 120), 0), 1440),
    duplicateCooldownHours: Math.min(Math.max(Number(row?.["duplicate_cooldown_hours"] ?? 72), 1), 720),
    approvedRssFeeds: parseApprovedRssFeeds(row?.["approved_rss_feeds_json"]),
    lastPlannedDate: String(row?.["last_planned_date"] || ""),
    lastRunAt: row?.["last_run_at"] ? String(row["last_run_at"]) : null,
    lastPublishedAt: row?.["last_published_at"] ? String(row["last_published_at"]) : null,
    lastWorkerTickAt: row?.["last_worker_tick_at"] ? String(row["last_worker_tick_at"]) : null,
    lastWorkerStatus: String(row?.["last_worker_status"] || "idle"),
    lastError: String(row?.["last_error"] || ""),
    updatedBy: String(row?.["updated_by"] || "system"),
    updatedAt: String(row?.["updated_at"] || "")
  };
}
async function ensureDefaultAutoConfig(db) {
  const existing = await db.get(`SELECT id FROM auto_publish_config WHERE id = 'default'`);
  if (!existing) {
    await db.run(
      `INSERT INTO auto_publish_config (
         id, enabled, paused, daily_target, publish_interval_minutes, timezone, schedule_times_json,
         selected_account_ids_json, approval_mode, use_ai, tone,
         rwanda_minimum_share, editorial_weights_json, max_catchup_per_run, catchup_max_age_minutes,
         duplicate_cooldown_hours, approved_rss_feeds_json,
         last_planned_date, last_error, updated_by, updated_at
       ) VALUES ('default', ?, ?, 72, 20, 'Africa/Kigali', ?, '[]', 'automatic', ?, 'editorial', 30, ?, 1, 120, 72, '[]', '', '', 'system', ?)`,
      [
        false,
        false,
        JSON.stringify(DEFAULT_AUTO_SCHEDULE_TIMES),
        false,
        JSON.stringify(DEFAULT_EDITORIAL_WEIGHTS),
        (/* @__PURE__ */ new Date()).toISOString()
      ]
    );
  }
}
async function getAutoPublishConfig() {
  const db = await getDb();
  await ensureDefaultAutoConfig(db);
  const row = await db.get(`SELECT * FROM auto_publish_config WHERE id = 'default'`);
  return mapAutoConfigRow(row);
}
async function acquireWorkerLock(db, lockName, ownerToken, leaseMs = 9e4) {
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + leaseMs).toISOString();
  return db.transaction(async (tx) => {
    await tx.run(`DELETE FROM worker_locks WHERE lock_name = ? AND expires_at <= ?`, [lockName, nowIso]);
    const res = await tx.run(
      `INSERT INTO worker_locks (lock_name, owner_token, acquired_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (lock_name) DO NOTHING`,
      [lockName, ownerToken, nowIso, expiresIso]
    );
    return res.changes > 0;
  });
}
async function releaseWorkerLock(db, lockName, ownerToken) {
  await db.run(`DELETE FROM worker_locks WHERE lock_name = ? AND owner_token = ?`, [
    lockName,
    ownerToken
  ]);
}
function evaluateAutoPublishEligibility(article, platform, compliance) {
  const title = (article.title || "").trim();
  const articleUrl = (article.article_url || "").trim();
  const imageUrl = (article.image_url || "").trim();
  if (!title || !articleUrl) {
    return { eligible: false, reason: "Article is missing title or News+ canonical URL." };
  }
  const copy = buildNewsroomFallbackCopy(
    {
      title,
      summary: article.summary || "",
      article_url: articleUrl,
      category: article.category || "News",
      region: article.region || "Africa",
      publisher_name: article.publisher_name || "News+",
      published_at: article.published_at ?? null
    },
    platform
  );
  if (platform === "youtube") {
    return {
      eligible: false,
      reason: "YouTube Data API v3 requires a video upload (MP4/MOV/WebM); text/image News+ articles are skipped."
    };
  }
  if (platform === "instagram") {
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) {
      return {
        eligible: false,
        reason: "Instagram Graph API requires a public HTTPS JPEG image; article featured image is missing or non-HTTPS."
      };
    }
    const cleanImg = imageUrl.split("?")[0].toLowerCase();
    if (/\.(png|gif|webp|bmp|svg)$/i.test(cleanImg)) {
      return {
        eligible: false,
        reason: "Instagram Graph API image containers only accept JPEG (.jpg/.jpeg) files."
      };
    }
    const mediaItems = [{ url: imageUrl, kind: "image", mimeType: "image/jpeg" }];
    const check2 = validatePostForPlatform(
      {
        platform,
        title: copy.title,
        content: copy.content,
        hashtags: copy.hashtags,
        mediaItems,
        articleUrl,
        platformConfig: { instagramMediaType: "IMAGE" }
      },
      compliance
    );
    if (!check2.ok) {
      return { eligible: false, reason: check2.reason };
    }
    return {
      eligible: true,
      mediaItems,
      platformConfig: { instagramMediaType: "IMAGE" }
    };
  }
  if (platform === "tiktok") {
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) {
      return {
        eligible: false,
        reason: "TikTok Content Posting API v2 requires a video or verified HTTPS image asset; no compatible media on article."
      };
    }
    const mediaItems = [{ url: imageUrl, kind: "image" }];
    const ttAudited = compliance?.tiktokAppAudited ?? isTikTokAppAudited();
    const platformConfig2 = {
      tiktokPrivacyLevel: ttAudited ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY",
      tiktokPostMode: "DIRECT_POST"
    };
    const check2 = validatePostForPlatform(
      {
        platform,
        title: copy.title,
        content: copy.content,
        hashtags: copy.hashtags,
        mediaItems,
        articleUrl,
        platformConfig: platformConfig2
      },
      { tiktokAppAudited: ttAudited }
    );
    if (!check2.ok) {
      return { eligible: false, reason: check2.reason };
    }
    return { eligible: true, mediaItems, platformConfig: platformConfig2 };
  }
  const platformConfig = platform === "facebook" ? { facebookPostType: "auto" } : {};
  const check = validatePostForPlatform(
    {
      platform,
      title: copy.title,
      content: copy.content,
      hashtags: copy.hashtags,
      mediaItems: [],
      articleUrl,
      platformConfig
    },
    compliance
  );
  if (!check.ok) {
    return { eligible: false, reason: check.reason };
  }
  return { eligible: true, mediaItems: [], platformConfig };
}
async function syncAutoPublishSlotForPost(postId) {
  const db = await getDb();
  const post = await db.get(
    `SELECT id, status, is_paused, error_message, retry_count, scheduled_at, updated_at
     FROM posts WHERE id = ?`,
    [postId]
  );
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!post) {
    await db.run(
      `UPDATE auto_publish_slots
       SET status = 'cancelled', reason = 'Post removed', updated_at = ?
       WHERE post_id = ?`,
      [now, postId]
    );
    return;
  }
  let nextSlotStatus = "planned";
  if (post.status === "published") nextSlotStatus = "published";
  else if (post.status === "failed") nextSlotStatus = "failed";
  else if (post.status === "cancelled") nextSlotStatus = "cancelled";
  else if (post.is_paused) nextSlotStatus = "paused";
  else if (post.status === "scheduled" || post.status === "approved" || post.status === "publishing") {
    nextSlotStatus = "scheduled";
  } else if (post.status === "pending_approval" || post.status === "draft") {
    nextSlotStatus = "pending_approval";
  }
  await db.run(
    `UPDATE auto_publish_slots
     SET status = ?,
         scheduled_at = COALESCE(?, scheduled_at),
         reason = CASE WHEN ? <> '' THEN ? ELSE reason END,
         updated_at = ?
     WHERE post_id = ?`,
    [
      nextSlotStatus,
      post.scheduled_at,
      post.error_message || "",
      post.error_message || "",
      now,
      postId
    ]
  );
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}
async function planForSingleDate(params) {
  const {
    db,
    config,
    targetDate,
    slotTimes,
    accounts,
    referenceDate,
    includePastSlots,
    actorId,
    actorEmail,
    articles,
    recentCooldownPosts,
    postedArticleAccounts,
    usedNormalizedUrlsInRun,
    usedTitlesInRun
  } = params;
  const existingSlots = await db.query(
    `SELECT slot_index, article_id, status
     FROM auto_publish_slots
     WHERE schedule_date = ?`,
    [targetDate]
  );
  const occupiedSlotIndexes = new Set(
    existingSlots.filter((s) => s.status !== "cancelled").map((s) => Number(s.slot_index))
  );
  const usedArticlesForDate = new Set(
    existingSlots.filter((s) => s.article_id && s.status !== "cancelled").map((s) => String(s.article_id))
  );
  const compliance = {
    youtubeAppAudited: isYouTubeAppAudited(),
    tiktokAppAudited: isTikTokAppAudited()
  };
  const approvalByPolicy = `auto-policy:${config.updatedBy || actorEmail}`;
  let windowTotal = params.baselineWindowTotal;
  let windowRwanda = params.baselineWindowRwanda;
  const categoryCounts = { ...params.baselineCategoryCounts };
  let plannedSlots = 0;
  let createdPosts = 0;
  let skippedSlots = 0;
  let skippedDestinations = 0;
  for (let slotIndex = 0; slotIndex < slotTimes.length; slotIndex++) {
    if (occupiedSlotIndexes.has(slotIndex)) {
      continue;
    }
    const slotTime = slotTimes[slotIndex];
    const scheduledAt = zonedLocalToUtcIso(targetDate, slotTime, config.timezone);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (!includePastSlots && new Date(scheduledAt).getTime() < referenceDate.getTime() - 5 * 60 * 1e3) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, '', NULL, NULL, ?, 'skipped', ?, ?, ?)`,
        [
          crypto5.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          isValidSocialPlatform(accounts[0].platform) ? accounts[0].platform : "linkedin",
          "Slot time already passed before daily queue planner executed.",
          nowIso,
          nowIso
        ]
      );
      skippedSlots += 1;
      occupiedSlotIndexes.add(slotIndex);
      continue;
    }
    const currentRwandaShare = windowTotal > 0 ? windowRwanda / windowTotal * 100 : 0;
    const needsRwandaBoost = config.rwandaMinimumShare > 0 && currentRwandaShare < config.rwandaMinimumShare;
    const totalCats = Math.max(
      1,
      categoryCounts.sports + categoryCounts.entertainment + categoryCounts.politics + categoryCounts.business_tech + categoryCounts.other
    );
    const categoryShares = {
      sports: categoryCounts.sports / totalCats,
      entertainment: categoryCounts.entertainment / totalCats,
      politics: categoryCounts.politics / totalCats,
      business_tech: categoryCounts.business_tech / totalCats,
      other: categoryCounts.other / totalCats
    };
    let chosenArticle = null;
    let chosenCategory = "other";
    let chosenIsRwanda = false;
    let chosenScore = -Infinity;
    let eligibleTargets = [];
    let skippedTargets = [];
    for (const candidate of articles) {
      if (usedArticlesForDate.has(candidate.id)) continue;
      if (isArticleDuplicateInCooldown(
        candidate,
        recentCooldownPosts,
        usedNormalizedUrlsInRun,
        usedTitlesInRun
      )) {
        continue;
      }
      const candEligible = [];
      const candSkipped = [];
      for (const acc of accounts) {
        const platform = isValidSocialPlatform(acc.platform) ? acc.platform : "linkedin";
        if (postedArticleAccounts.has(`${candidate.id}:${acc.id}`)) {
          candSkipped.push({
            account: acc,
            platform,
            reason: `Article already exists for ${acc.display_name} (${platform}).`
          });
          continue;
        }
        const evalRes = evaluateAutoPublishEligibility(candidate, platform, compliance);
        if (!evalRes.eligible) {
          candSkipped.push({
            account: acc,
            platform,
            reason: evalRes.reason
          });
          continue;
        }
        candEligible.push({
          account: acc,
          platform,
          mediaItems: evalRes.mediaItems,
          platformConfig: evalRes.platformConfig
        });
      }
      if (candEligible.length === 0) continue;
      const editorialCategory = candidate.editorial_category || classifyEditorialCategory(candidate);
      const rwandaRel = candidate.is_rwanda !== void 0 ? {
        isRwanda: Boolean(candidate.is_rwanda),
        confidence: Number(candidate.rwanda_confidence ?? (candidate.is_rwanda ? 70 : 0))
      } : classifyRwandaRelevance(candidate);
      const score = scoreEditorialCandidate({
        article: candidate,
        editorialCategory,
        isRwanda: rwandaRel.isRwanda,
        rwandaConfidence: rwandaRel.confidence,
        needsRwandaBoost,
        categoryShares,
        weights: config.editorialWeights,
        referenceDate
      });
      if (score > chosenScore) {
        chosenScore = score;
        chosenArticle = candidate;
        chosenCategory = editorialCategory;
        chosenIsRwanda = rwandaRel.isRwanda;
        eligibleTargets = candEligible;
        skippedTargets = candSkipped;
      }
    }
    if (!chosenArticle) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, '', NULL, NULL, ?, 'skipped', ?, ?, ?)`,
        [
          crypto5.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          isValidSocialPlatform(accounts[0].platform) ? accounts[0].platform : "linkedin",
          "No remaining eligible non-duplicate News+ articles available for this slot.",
          nowIso,
          nowIso
        ]
      );
      skippedSlots += 1;
      occupiedSlotIndexes.add(slotIndex);
      continue;
    }
    usedArticlesForDate.add(chosenArticle.id);
    const normUrl = normalizeUrlForDedup(chosenArticle.original_url || chosenArticle.article_url);
    if (normUrl) usedNormalizedUrlsInRun.add(normUrl);
    const normAltUrl = normalizeUrlForDedup(chosenArticle.article_url);
    if (normAltUrl) usedNormalizedUrlsInRun.add(normAltUrl);
    usedTitlesInRun.push({ title: chosenArticle.title, summary: chosenArticle.summary });
    occupiedSlotIndexes.add(slotIndex);
    plannedSlots += 1;
    windowTotal += 1;
    if (chosenIsRwanda) windowRwanda += 1;
    categoryCounts[chosenCategory] += 1;
    const distinctPlatforms = Array.from(new Set(eligibleTargets.map((t) => t.platform)));
    const deterministicCopies = config.tone && config.tone !== "editorial" ? await generateMultiPlatformArticleDrafts({
      platforms: distinctPlatforms,
      title: chosenArticle.title,
      summary: chosenArticle.summary,
      articleUrl: chosenArticle.article_url,
      category: chosenArticle.category,
      region: chosenArticle.region,
      publisherName: chosenArticle.publisher_name,
      publishedAt: chosenArticle.published_at,
      tone: config.tone
    }) : {};
    const distributionGroupId = crypto5.randomUUID();
    const factuality = evaluateEditorialFactuality(chosenArticle, chosenCategory);
    const isAutoApproved = config.approvalMode === "automatic" && !factuality.requiresManualReview;
    const postStatus = isAutoApproved ? "scheduled" : "pending_approval";
    const slotStatus = isAutoApproved ? "scheduled" : "pending_approval";
    const approvalPolicy = config.approvalMode === "automatic" ? factuality.requiresManualReview ? "factuality-hold" : "auto-24x7-editorial" : "manual-approval-required";
    const approvalReason = config.approvalMode === "automatic" ? factuality.requiresManualReview ? factuality.reason : "Auto-approved under active 24/7 newsroom publishing policy after attribution and factuality checks." : "Manual approval fallback mode is active.";
    for (const target of eligibleTargets) {
      const copy = deterministicCopies[target.platform] ?? buildNewsroomFallbackCopy(
        {
          ...chosenArticle,
          editorial_category: chosenCategory,
          is_rwanda: chosenIsRwanda
        },
        target.platform
      );
      const hashtags = normalizeHashtags(copy.hashtags);
      let content = copy.content.trim();
      if ((target.platform === "linkedin" || target.platform === "facebook") && !content.includes(chosenArticle.article_url)) {
        content = `${content}

Read full coverage on News+: ${chosenArticle.article_url}`;
      }
      const postId = crypto5.randomUUID();
      const mediaUrls = target.mediaItems.map((m) => m.url);
      const idempotencyKey = `auto-${targetDate}-${slotIndex}-${chosenArticle.external_id}-${target.account.id}-${crypto5.randomBytes(4).toString("hex")}`;
      const insertedPost = await db.transaction(async (tx) => {
        const slotInsert = await tx.run(
          `INSERT INTO auto_publish_slots (
             id, schedule_date, slot_index, slot_time, scheduled_at,
             article_id, article_title, post_id, account_id, platform,
             status, reason, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
          [
            crypto5.randomUUID(),
            targetDate,
            slotIndex,
            slotTime,
            scheduledAt,
            chosenArticle.id,
            chosenArticle.title,
            target.account.id,
            target.platform,
            slotStatus,
            approvalReason,
            nowIso,
            nowIso
          ]
        );
        if (slotInsert.changes === 0) {
          return false;
        }
        await tx.run(
          `INSERT INTO posts (
             id, title, content, hashtags_json, media_urls_json, media_items_json,
             platform_config_json, distribution_group_id, article_id,
             article_url, article_title, article_summary, article_image_url,
             account_id, platform, status, ai_generated, approval_required,
             approved_by, approved_at, scheduled_at,
             auto_scheduled, auto_schedule_date, auto_slot_time, is_paused,
             editorial_category, is_rwanda, approval_policy, approval_reason,
             idempotency_key, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            postId,
            copy.title || chosenArticle.title,
            content,
            JSON.stringify(hashtags),
            JSON.stringify(mediaUrls),
            JSON.stringify(target.mediaItems),
            JSON.stringify(target.platformConfig),
            distributionGroupId,
            chosenArticle.id,
            chosenArticle.article_url,
            chosenArticle.title,
            chosenArticle.summary,
            chosenArticle.image_url,
            target.account.id,
            target.platform,
            postStatus,
            false,
            !isAutoApproved,
            isAutoApproved ? approvalByPolicy : null,
            isAutoApproved ? nowIso : null,
            scheduledAt,
            true,
            targetDate,
            slotTime,
            false,
            chosenCategory,
            chosenIsRwanda,
            approvalPolicy,
            approvalReason,
            idempotencyKey,
            actorEmail,
            nowIso,
            nowIso
          ]
        );
        await tx.run(
          `UPDATE auto_publish_slots SET post_id = ?, updated_at = ?
           WHERE schedule_date = ? AND slot_index = ? AND account_id = ? AND status <> 'cancelled'`,
          [postId, nowIso, targetDate, slotIndex, target.account.id]
        );
        await tx.run(`UPDATE news_articles SET status = 'drafted' WHERE id = ? AND status = 'new'`, [
          chosenArticle.id
        ]);
        return true;
      });
      if (insertedPost) {
        postedArticleAccounts.add(`${chosenArticle.id}:${target.account.id}`);
        createdPosts += 1;
        if (isAutoApproved) {
          await recordAuditLog({
            actorId,
            actorEmail,
            action: "post.auto_approved",
            resourceType: "post",
            resourceId: postId,
            details: `Policy=${approvalPolicy}; Category=${chosenCategory}; Rwanda=${chosenIsRwanda}; Reason=${approvalReason}`
          });
        } else if (config.approvalMode === "automatic" && factuality.requiresManualReview) {
          await recordAuditLog({
            actorId,
            actorEmail,
            action: "post.auto_approval_held",
            resourceType: "post",
            resourceId: postId,
            details: `Policy=${approvalPolicy}; Reason=${approvalReason}`
          });
        }
      }
    }
    for (const skipped of skippedTargets) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'skipped', ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        [
          crypto5.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          chosenArticle.id,
          chosenArticle.title,
          skipped.account.id,
          skipped.platform,
          skipped.reason,
          nowIso,
          nowIso
        ]
      );
      skippedDestinations += 1;
    }
  }
  return {
    scheduleDate: targetDate,
    plannedSlots,
    createdPosts,
    skippedSlots,
    skippedDestinations
  };
}
async function planDailyAutoPublish(options = {}) {
  const db = await getDb();
  const config = await getAutoPublishConfig();
  const referenceDate = options.referenceDate ?? /* @__PURE__ */ new Date();
  const zonedNow = getZonedDateAndTimeParts(referenceDate, config.timezone);
  const todayInZone = zonedNow.date;
  if (!config.enabled && !options.allowWhenDisabled) {
    return {
      scheduleDate: options.scheduleDate || todayInZone,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: "Auto-publishing is disabled."
    };
  }
  if (config.paused && !options.allowWhenDisabled) {
    return {
      scheduleDate: options.scheduleDate || todayInZone,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: "Auto-publishing is currently paused."
    };
  }
  const slotTimes = resolveEffectiveSlotTimes(
    config.scheduleTimes,
    config.dailyTarget,
    config.publishIntervalMinutes
  );
  let targetDate = options.scheduleDate || todayInZone;
  let lookaheadTomorrowDate = null;
  if (!options.scheduleDate && !options.includePastSlots) {
    const lastTime = slotTimes[slotTimes.length - 1];
    const lastIso = zonedLocalToUtcIso(todayInZone, lastTime, config.timezone);
    if (new Date(lastIso).getTime() < referenceDate.getTime() - 5 * 60 * 1e3) {
      targetDate = addDaysToDateStr(todayInZone, 1);
    } else {
      const remainingFutureSlots = slotTimes.filter((t) => {
        const iso = zonedLocalToUtcIso(todayInZone, t, config.timezone);
        return new Date(iso).getTime() >= referenceDate.getTime() - 5 * 60 * 1e3;
      });
      if (remainingFutureSlots.length <= 4 || zonedNow.time >= "22:00") {
        lookaheadTomorrowDate = addDaysToDateStr(todayInZone, 1);
      }
    }
  }
  if (config.selectedAccountIds.length === 0) {
    const errMsg = "Select at least one connected social account before running automatic publishing.";
    await db.run(
      `UPDATE auto_publish_config SET last_error = ?, last_run_at = ?, updated_at = ? WHERE id = 'default'`,
      [errMsg, (/* @__PURE__ */ new Date()).toISOString(), (/* @__PURE__ */ new Date()).toISOString()]
    );
    return {
      scheduleDate: targetDate,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: errMsg
    };
  }
  const placeholders = config.selectedAccountIds.map(() => "?").join(",");
  const accounts = await db.query(
    `SELECT id, platform, display_name, status
     FROM social_accounts
     WHERE id IN (${placeholders}) AND status = 'connected'`,
    config.selectedAccountIds
  );
  if (accounts.length === 0) {
    const errMsg = "None of the selected participating accounts are currently connected. Reconnect an account in Accounts & Setup.";
    await db.run(
      `UPDATE auto_publish_config SET last_error = ?, last_run_at = ?, updated_at = ? WHERE id = 'default'`,
      [errMsg, (/* @__PURE__ */ new Date()).toISOString(), (/* @__PURE__ */ new Date()).toISOString()]
    );
    return {
      scheduleDate: targetDate,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: errMsg
    };
  }
  const countArticlesRow = await db.get(
    `SELECT COUNT(*) as cnt FROM news_articles WHERE status <> 'ignored' AND archived_at IS NULL`
  );
  if (options.forceSyncNews || Number(countArticlesRow?.cnt ?? 0) < Math.min(30, slotTimes.length)) {
    try {
      await syncNewsPlusArticles(50, config.approvedRssFeeds);
    } catch {
    }
  }
  const articles = await db.query(
    `SELECT id, external_id, title, article_url, original_url, summary, image_url,
            category, region, publisher_name, published_at, fetched_at,
            editorial_category, is_rwanda, rwanda_confidence, normalized_url, normalized_title
     FROM news_articles
     WHERE status <> 'ignored' AND archived_at IS NULL
     ORDER BY COALESCE(published_at, fetched_at) DESC, fetched_at DESC
     LIMIT 300`
  );
  const cooldownCutoffIso = new Date(
    referenceDate.getTime() - config.duplicateCooldownHours * 36e5
  ).toISOString();
  const existingPostsRows = await db.query(
    `SELECT article_id, account_id, platform, article_url, article_title, title, article_summary,
            editorial_category, is_rwanda, created_at, published_at
     FROM posts
     WHERE status <> 'cancelled'
       AND archived_at IS NULL
       AND (
         created_at >= ?
         OR published_at >= ?
         OR status IN ('draft', 'pending_approval', 'approved', 'scheduled', 'publishing')
       )
     ORDER BY COALESCE(published_at, created_at) DESC
     LIMIT 1000`,
    [cooldownCutoffIso, cooldownCutoffIso]
  );
  const postedArticleAccounts = /* @__PURE__ */ new Set();
  const candidateIds = articles.map((a) => a.id).filter(Boolean);
  if (candidateIds.length > 0) {
    const idPlaceholders = candidateIds.map(() => "?").join(",");
    const existingPairs = await db.query(
      `SELECT DISTINCT article_id, account_id
       FROM posts
       WHERE status <> 'cancelled'
         AND article_id IN (${idPlaceholders})
         AND account_id IS NOT NULL`,
      candidateIds
    );
    for (const pair of existingPairs) {
      if (pair.article_id && pair.account_id) {
        postedArticleAccounts.add(`${pair.article_id}:${pair.account_id}`);
      }
    }
  }
  const recentCooldownPosts = [];
  for (const r of existingPostsRows) {
    if (r.article_id && r.account_id) {
      postedArticleAccounts.add(`${r.article_id}:${r.account_id}`);
    }
    const activityTs = r.published_at || r.created_at;
    if (!activityTs || activityTs >= cooldownCutoffIso) {
      recentCooldownPosts.push({
        article_id: r.article_id,
        account_id: r.account_id,
        article_url: r.article_url || "",
        article_title: r.article_title || "",
        title: r.title || "",
        article_summary: r.article_summary || "",
        editorial_category: r.editorial_category,
        is_rwanda: r.is_rwanda
      });
    }
  }
  const coverage = await computeEditorialCoverageMetrics(db, referenceDate, config);
  const categoryCounts = {
    sports: 0,
    entertainment: 0,
    politics: 0,
    business_tech: 0,
    other: 0
  };
  for (const item of coverage.topicDistribution) {
    categoryCounts[item.category] = item.publishedCount;
  }
  const actorId = options.actor?.id || "system-worker";
  const actorEmail = options.actor?.email || "scheduler@newsplus.ink";
  const usedNormalizedUrlsInRun = /* @__PURE__ */ new Set();
  const usedTitlesInRun = [];
  const primaryResult = await planForSingleDate({
    db,
    config,
    targetDate,
    slotTimes,
    accounts,
    referenceDate,
    includePastSlots: Boolean(options.includePastSlots),
    actorId,
    actorEmail,
    articles,
    recentCooldownPosts,
    postedArticleAccounts,
    usedNormalizedUrlsInRun,
    usedTitlesInRun,
    baselineWindowTotal: coverage.rwandaCoverage.totalPublished + coverage.rwandaCoverage.plannedTotalToday,
    baselineWindowRwanda: coverage.rwandaCoverage.rwandaPublished + coverage.rwandaCoverage.plannedRwandaToday,
    baselineCategoryCounts: categoryCounts
  });
  if (lookaheadTomorrowDate) {
    await planForSingleDate({
      db,
      config,
      targetDate: lookaheadTomorrowDate,
      slotTimes,
      accounts,
      referenceDate,
      includePastSlots: false,
      actorId,
      actorEmail,
      articles,
      recentCooldownPosts,
      postedArticleAccounts,
      usedNormalizedUrlsInRun,
      usedTitlesInRun,
      baselineWindowTotal: coverage.rwandaCoverage.totalPublished + coverage.rwandaCoverage.plannedTotalToday + primaryResult.plannedSlots,
      baselineWindowRwanda: coverage.rwandaCoverage.rwandaPublished + coverage.rwandaCoverage.plannedRwandaToday,
      baselineCategoryCounts: categoryCounts
    });
  }
  const doneNow = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `UPDATE auto_publish_config
     SET last_planned_date = ?, last_run_at = ?, last_error = '', updated_at = ?
     WHERE id = 'default'`,
    [targetDate, doneNow, doneNow]
  );
  if (primaryResult.plannedSlots > 0 || primaryResult.createdPosts > 0) {
    await recordAuditLog({
      actorId,
      actorEmail,
      action: "auto_publish.daily_planned",
      resourceType: "auto_publish_config",
      resourceId: targetDate,
      details: `Planned ${primaryResult.plannedSlots} slots (${primaryResult.createdPosts} posts, ${primaryResult.skippedSlots} skipped slots, ${primaryResult.skippedDestinations} skipped destinations) for ${targetDate} (${config.timezone})`
    });
  }
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
  return primaryResult;
}

// server/publisher.ts
var UPLOADS_DIR = path3.resolve(process.cwd(), "data", "uploads");
var DEFAULT_PUBLISH_LEASE_MS = 12e4;
var PUBLISH_HEARTBEAT_INTERVAL_MS = 3e4;
var refreshMutexes = /* @__PURE__ */ new Map();
async function withAccountRefreshLock(accountId, fn) {
  const prev = refreshMutexes.get(accountId) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  refreshMutexes.set(accountId, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (refreshMutexes.get(accountId) === chained) {
      refreshMutexes.delete(accountId);
    }
  }
}
function getUploadsDir() {
  if (!fs3.existsSync(UPLOADS_DIR)) {
    fs3.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  return UPLOADS_DIR;
}
function validateMediaMagicBytes(buffer, expectedExt) {
  if (!buffer || buffer.byteLength < 4) return false;
  switch (expectedExt) {
    case ".jpg":
      return buffer.byteLength >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
    case ".png":
      return buffer.byteLength >= 8 && buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71 && buffer[4] === 13 && buffer[5] === 10 && buffer[6] === 26 && buffer[7] === 10;
    case ".gif": {
      if (buffer.byteLength < 6) return false;
      const sig = buffer.subarray(0, 6).toString("ascii");
      return sig === "GIF87a" || sig === "GIF89a";
    }
    case ".webp":
      return buffer.byteLength >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    case ".mp4":
      return buffer.byteLength >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp";
    case ".mov": {
      if (buffer.byteLength < 8) return false;
      const box = buffer.subarray(4, 8).toString("ascii");
      return box === "ftyp" || box === "moov" || box === "wide" || box === "mdat" || box === "free";
    }
    case ".webm":
      return buffer.byteLength >= 4 && buffer[0] === 26 && buffer[1] === 69 && buffer[2] === 223 && buffer[3] === 163;
    default:
      return false;
  }
}
function detectImageMimeFromMagicBytes(buffer) {
  if (!buffer || buffer.byteLength < 4) return null;
  if (validateMediaMagicBytes(buffer, ".jpg")) return "image/jpeg";
  if (validateMediaMagicBytes(buffer, ".png")) return "image/png";
  if (validateMediaMagicBytes(buffer, ".gif")) return "image/gif";
  if (validateMediaMagicBytes(buffer, ".webp")) return "image/webp";
  return null;
}
async function cleanupUnusedUploads(options = {}) {
  const minAgeMs = Math.max(options.minAgeMs ?? 24 * 60 * 60 * 1e3, 0);
  const uploadsDir = getUploadsDir();
  const entries = fs3.readdirSync(uploadsDir, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  if (files.length === 0) return { scanned: 0, deleted: [], reclaimedBytes: 0 };
  const db = await getDb();
  const rows = await db.query(
    `SELECT media_urls_json, media_items_json, article_image_url
     FROM posts
     WHERE status <> 'cancelled' OR archived_at IS NOT NULL`
  );
  const articleRows = await db.query(
    `SELECT image_url FROM news_articles WHERE image_url LIKE '/api/uploads/%'`
  );
  const referenced = /* @__PURE__ */ new Set();
  const recordUrl = (u) => {
    if (typeof u === "string" && u.startsWith("/api/uploads/")) {
      const base = u.slice("/api/uploads/".length).split("?")[0];
      if (/^[a-zA-Z0-9._-]+$/.test(base)) referenced.add(base);
    }
  };
  for (const row of rows) {
    try {
      const urls = JSON.parse(row.media_urls_json || "[]");
      if (Array.isArray(urls)) urls.forEach(recordUrl);
    } catch {
    }
    try {
      const items = JSON.parse(row.media_items_json || "[]");
      if (Array.isArray(items)) items.forEach((it) => it?.url && recordUrl(it.url));
    } catch {
    }
    if (row.article_image_url) {
      recordUrl(row.article_image_url);
    }
  }
  for (const art of articleRows) {
    if (art.image_url) recordUrl(art.image_url);
  }
  const cutoffMs = Date.now() - minAgeMs;
  const deleted = [];
  let reclaimedBytes = 0;
  for (const file of files) {
    if (referenced.has(file)) continue;
    const resolved = path3.resolve(uploadsDir, file);
    if (!resolved.startsWith(uploadsDir + path3.sep)) continue;
    try {
      const stat = fs3.statSync(resolved);
      if (stat.mtimeMs <= cutoffMs) {
        fs3.unlinkSync(resolved);
        deleted.push(file);
        reclaimedBytes += stat.size;
      }
    } catch {
    }
  }
  return { scanned: files.length, deleted, reclaimedBytes };
}
async function loadAppSettings() {
  const db = await getDb();
  const rows = await db.query("SELECT key, value FROM app_settings");
  const map = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return {
    require_approval_for_all: map["require_approval_for_all"] !== "false",
    require_approval_for_ai: map["require_approval_for_ai"] !== "false",
    auto_fetch_newsplus: map["auto_fetch_newsplus"] !== "false",
    auto_draft_top_articles: map["auto_draft_top_articles"] === "true",
    default_timezone: map["default_timezone"] || "Africa/Kigali",
    target_linkedin_profile_url: map["target_linkedin_profile_url"] || "https://www.linkedin.com/in/musonijulius/"
  };
}
function extensionToMimeType(ext) {
  switch (ext.toLowerCase()) {
    case ".png":
      return "image/png";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".mp4":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".webm":
      return "video/webm";
    case ".m4v":
      return "video/mp4";
    default:
      return "image/jpeg";
  }
}
function loadLocalUploadBuffer(mediaUrl) {
  const prefix = "/api/uploads/";
  if (!mediaUrl.startsWith(prefix)) return null;
  const filename = mediaUrl.slice(prefix.length);
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
  const baseDir = getUploadsDir();
  const resolved = path3.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path3.sep) || !fs3.existsSync(resolved)) {
    return null;
  }
  const buffer = fs3.readFileSync(resolved);
  const mimeType = extensionToMimeType(path3.extname(filename));
  const kind = inferMediaKind(filename, mimeType);
  return { buffer, mimeType, fileName: filename, kind };
}
async function fetchExternalMediaBuffer(url, maxBytes = 100 * 1024 * 1024, options = {}) {
  try {
    validateExternalHttpUrl(url);
    const acceptHeader = options.imageOnly || options.linkedInCompatibleImageOnly ? "image/jpeg,image/png,image/gif,*/*;q=0.5" : "image/jpeg,image/png,image/gif,video/mp4,video/quicktime,*/*;q=0.5";
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(3e4),
      headers: {
        Accept: acceptHeader,
        "User-Agent": "NewsPlusSocialPublisher/2.0 (+https://publisher.newsplus.ink)"
      }
    });
    if (!resp.ok) return null;
    const contentLength = Number(resp.headers.get("content-length") || "0");
    if (contentLength > maxBytes) return null;
    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > maxBytes) return null;
    const buffer = Buffer.from(arrayBuf);
    const rawContentType = (resp.headers.get("content-type") || "application/octet-stream").split(";")[0].trim().toLowerCase();
    const detectedImageMime = detectImageMimeFromMagicBytes(buffer);
    if (options.linkedInCompatibleImageOnly) {
      if (detectedImageMime === "image/jpeg" || detectedImageMime === "image/png" || detectedImageMime === "image/gif") {
        return { buffer, mimeType: detectedImageMime };
      }
      return null;
    }
    if (options.imageOnly) {
      if (detectedImageMime) {
        return { buffer, mimeType: detectedImageMime };
      }
      return null;
    }
    if (detectedImageMime) {
      return { buffer, mimeType: detectedImageMime };
    }
    if (rawContentType.startsWith("text/") || rawContentType === "application/json" || rawContentType === "application/xml" || rawContentType === "application/xhtml+xml") {
      return null;
    }
    const mimeType = rawContentType === "image/jpg" ? "image/jpeg" : rawContentType;
    return { buffer, mimeType };
  } catch {
    return null;
  }
}
async function executePublishPost(postId, actor, options = {}) {
  const db = await getDb();
  const settings = await loadAppSettings();
  const leaseMs = Math.max(options.leaseMs ?? DEFAULT_PUBLISH_LEASE_MS, 500);
  const heartbeatIntervalMs = Math.max(
    options.heartbeatIntervalMs ?? PUBLISH_HEARTBEAT_INTERVAL_MS,
    100
  );
  const post = await db.get("SELECT * FROM posts WHERE id = ?", [postId]);
  if (!post) {
    return { ok: false, postId, error: "Post not found." };
  }
  const platform = isValidSocialPlatform(post.platform) ? post.platform : "linkedin";
  const spec = getPlatformSpec(platform);
  const adapter = getPlatformAdapter(platform);
  const approvalCheck = validateApprovalForPublish(
    {
      aiGenerated: Boolean(post.ai_generated),
      approvalRequired: Boolean(post.approval_required),
      approvedBy: post.approved_by,
      approvedAt: post.approved_at,
      status: post.status
    },
    settings
  );
  if (!approvalCheck.ok) {
    return { ok: false, postId, error: approvalCheck.reason };
  }
  const account = post.account_id ? await db.get("SELECT * FROM social_accounts WHERE id = ?", [post.account_id]) : post.article_id ? await db.get(
    `SELECT sa.*
           FROM social_accounts sa
           WHERE sa.platform = ?
             AND sa.status = 'connected'
             AND NOT EXISTS (
               SELECT 1 FROM posts p2
               WHERE p2.article_id = ?
                 AND p2.account_id = sa.id
                 AND p2.status <> 'cancelled'
                 AND p2.id <> ?
             )
           ORDER BY sa.updated_at DESC
           LIMIT 1`,
    [platform, post.article_id, post.id]
  ) : await db.get(
    `SELECT * FROM social_accounts WHERE platform = ? AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
    [platform]
  );
  if (!account || account.status === "disconnected") {
    return {
      ok: false,
      postId,
      error: `No connected ${spec.label} account. Connect ${spec.label} in Accounts & Setup before publishing.`
    };
  }
  if (account.platform !== platform) {
    return {
      ok: false,
      postId,
      error: `Selected account belongs to ${account.platform}, but this post targets ${spec.label}.`
    };
  }
  if (account.status === "expired") {
    return {
      ok: false,
      postId,
      error: `${spec.label} access token has expired. Reconnect your ${spec.label} account to resume publishing.`
    };
  }
  const lockToken = crypto6.randomUUID();
  const lockOwner = `${os.hostname()}:${process.pid}`;
  const acquiredAt = /* @__PURE__ */ new Date();
  const lockRes = await db.run(
    `UPDATE posts
     SET status = 'publishing',
         publish_lock_token = ?,
         publish_lock_owner = ?,
         publish_lock_heartbeat_at = ?,
         publish_lock_expires_at = ?,
         updated_at = ?
     WHERE id = ?
       AND status IN ('draft', 'pending_approval', 'approved', 'scheduled', 'failed')
       AND publish_lock_token = ''`,
    [
      lockToken,
      lockOwner,
      acquiredAt.toISOString(),
      new Date(acquiredAt.getTime() + leaseMs).toISOString(),
      acquiredAt.toISOString(),
      postId
    ]
  );
  if (lockRes.changes === 0) {
    return {
      ok: false,
      postId,
      error: "Post is already publishing or has already been published."
    };
  }
  const renewLease = async () => {
    const beatAt = /* @__PURE__ */ new Date();
    const res = await db.run(
      `UPDATE posts
       SET publish_lock_heartbeat_at = ?,
           publish_lock_expires_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [
        beatAt.toISOString(),
        new Date(beatAt.getTime() + leaseMs).toISOString(),
        beatAt.toISOString(),
        postId,
        lockToken
      ]
    );
    return res.changes > 0;
  };
  const heartbeatTimer = setInterval(() => {
    void renewLease().catch(() => {
    });
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();
  try {
    let accessToken = "";
    try {
      accessToken = decryptSecret(account.encrypted_access_token);
    } catch {
      await markPublishFailure(
        db,
        { ...post, platform },
        account,
        actor,
        lockToken,
        "Stored OAuth token could not be decrypted."
      );
      return { ok: false, postId, error: "Stored OAuth token could not be decrypted." };
    }
    if (account.token_expires_at && new Date(account.token_expires_at).getTime() <= Date.now() + 5 * 60 * 1e3) {
      const refreshOutcome = await withAccountRefreshLock(account.id, async () => {
        const latest = await db.get(
          `SELECT encrypted_access_token, encrypted_refresh_token, token_expires_at, status
           FROM social_accounts WHERE id = ?`,
          [account.id]
        );
        if (!latest || latest.status === "disconnected") {
          return {
            ok: false,
            error: `No connected ${spec.label} account. Reconnect ${spec.label} in Accounts & Setup.`
          };
        }
        if (latest.status === "connected" && latest.token_expires_at && new Date(latest.token_expires_at).getTime() > Date.now() + 5 * 60 * 1e3) {
          return {
            ok: true,
            accessToken: decryptSecret(latest.encrypted_access_token)
          };
        }
        const refreshEnc = latest.encrypted_refresh_token || account.encrypted_refresh_token;
        if (refreshEnc && adapter.refreshAccessToken) {
          try {
            const refreshPlain = decryptSecret(refreshEnc);
            const refreshed = await adapter.refreshAccessToken(refreshPlain);
            const newExpires = refreshed.expiresInSec ? new Date(Date.now() + refreshed.expiresInSec * 1e3).toISOString() : null;
            await db.run(
              `UPDATE social_accounts
               SET encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?, status = 'connected', updated_at = ?
               WHERE id = ?`,
              [
                encryptSecret(refreshed.accessToken),
                refreshed.refreshToken ? encryptSecret(refreshed.refreshToken) : refreshEnc,
                newExpires,
                (/* @__PURE__ */ new Date()).toISOString(),
                account.id
              ]
            );
            return { ok: true, accessToken: refreshed.accessToken };
          } catch {
            await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
              (/* @__PURE__ */ new Date()).toISOString(),
              account.id
            ]);
            return {
              ok: false,
              error: `${spec.label} access token expired and refresh failed. Please reconnect ${spec.label}.`
            };
          }
        }
        await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
          (/* @__PURE__ */ new Date()).toISOString(),
          account.id
        ]);
        return {
          ok: false,
          error: `${spec.label} access token expired. Please reconnect your ${spec.label} account.`
        };
      });
      if (!refreshOutcome.ok) {
        await markPublishFailure(
          db,
          { ...post, platform },
          account,
          actor,
          lockToken,
          refreshOutcome.error
        );
        return { ok: false, postId, error: refreshOutcome.error };
      }
      accessToken = refreshOutcome.accessToken;
    }
    let hashtags = [];
    let mediaUrls = [];
    let rawMediaItems = [];
    let platformConfig = {};
    let accountMetadata = {};
    try {
      hashtags = JSON.parse(post.hashtags_json || "[]");
    } catch {
      hashtags = [];
    }
    try {
      mediaUrls = JSON.parse(post.media_urls_json || "[]");
    } catch {
      mediaUrls = [];
    }
    try {
      rawMediaItems = JSON.parse(post.media_items_json || "[]");
    } catch {
      rawMediaItems = [];
    }
    try {
      platformConfig = JSON.parse(post.platform_config_json || "{}");
    } catch {
      platformConfig = {};
    }
    try {
      accountMetadata = JSON.parse(account.metadata_json || "{}");
    } catch {
      accountMetadata = {};
    }
    const mediaItems = normalizeMediaItems(mediaUrls, rawMediaItems);
    const platformCheck = validatePostForPlatform(
      {
        platform,
        title: post.title,
        content: post.content,
        hashtags,
        mediaItems,
        articleUrl: post.article_url,
        platformConfig
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited()
      }
    );
    if (!platformCheck.ok) {
      await markPublishFailure(
        db,
        { ...post, platform },
        account,
        actor,
        lockToken,
        platformCheck.reason
      );
      return { ok: false, postId, error: platformCheck.reason };
    }
    const formatted = formatPlatformContent(platform, {
      content: post.content,
      hashtags,
      articleUrl: post.article_url,
      title: platformConfig.youtubeTitle || post.title
    });
    const mediaPayloads = [];
    for (const item of mediaItems.slice(0, 35)) {
      const local = loadLocalUploadBuffer(item.url);
      if (local) {
        mediaPayloads.push({
          url: item.url,
          kind: item.kind || local.kind,
          mimeType: item.mimeType || local.mimeType,
          buffer: local.buffer,
          fileName: item.fileName || local.fileName,
          publicFetchUrl: buildSignedMediaUrl(local.fileName, 1800),
          altText: post.title || `${spec.label} attachment`
        });
        continue;
      }
      if (item.url.startsWith("http://") || item.url.startsWith("https://")) {
        const fetched = await fetchExternalMediaBuffer(
          item.url,
          Math.max(spec.mediaLimits.maxVideoSizeMb, spec.mediaLimits.maxImageSizeMb) * 1024 * 1024
        );
        const resolvedMime = item.mimeType || fetched?.mimeType || (item.kind === "video" ? "video/mp4" : "image/jpeg");
        const resolvedKind = inferMediaKind(item.url, resolvedMime);
        mediaPayloads.push({
          url: item.url,
          kind: item.kind || resolvedKind,
          mimeType: resolvedMime,
          buffer: fetched?.buffer,
          fileName: item.fileName,
          publicFetchUrl: item.url,
          altText: post.title || `${spec.label} attachment`
        });
      }
    }
    let articleThumbnail;
    if (mediaPayloads.length === 0 && post.article_url) {
      let resolvedArticleImageUrl = post.article_image_url || "";
      if (!resolvedArticleImageUrl && post.article_id) {
        const linkedArticle = await db.get(
          `SELECT image_url FROM news_articles WHERE id = ?`,
          [post.article_id]
        );
        if (linkedArticle?.image_url) {
          resolvedArticleImageUrl = linkedArticle.image_url;
        }
      }
      if (resolvedArticleImageUrl) {
        if (resolvedArticleImageUrl.startsWith("/api/uploads/")) {
          const localThumb = loadLocalUploadBuffer(resolvedArticleImageUrl);
          if (localThumb && localThumb.kind === "image") {
            articleThumbnail = { buffer: localThumb.buffer, mimeType: localThumb.mimeType };
          }
        } else {
          const fetchedThumb = await fetchExternalMediaBuffer(resolvedArticleImageUrl, 8 * 1024 * 1024, {
            imageOnly: true,
            linkedInCompatibleImageOnly: platform === "linkedin"
          });
          if (fetchedThumb && fetchedThumb.mimeType.startsWith("image/")) {
            articleThumbnail = fetchedThumb;
          }
        }
      }
    }
    const lockActive = await renewLease();
    if (!lockActive) {
      return {
        ok: false,
        postId,
        error: `Publishing lease expired or was reclaimed before ${spec.label} request was sent.`
      };
    }
    const result = await adapter.publish({
      accessToken,
      account: {
        id: account.id,
        platformAccountId: account.platform_account_id,
        displayName: account.display_name,
        metadata: accountMetadata
      },
      title: formatted.title || post.title || post.article_title || "News+ Update",
      formattedText: formatted.text,
      hashtags: formatted.hashtags,
      articleUrl: post.article_url || "",
      articleTitle: post.article_title || post.title || "News+ Story",
      articleSummary: post.article_summary || "",
      articleThumbnail,
      media: mediaPayloads,
      platformConfig
    });
    const finalizeOutcome = await finalizePublishedPost(db, {
      postId: post.id,
      platform,
      accountId: account.id,
      accountDisplayName: account.display_name,
      commentary: formatted.text,
      articleUrl: post.article_url || "",
      articleTitle: post.article_title || "",
      approvedBy: post.approved_by || actor.email,
      platformPostId: result.platformPostId,
      platformUrl: result.platformUrl || "",
      metadata: result.metadata,
      lockToken
    }).catch(async (txErr) => {
      const txMsg = txErr instanceof Error ? txErr.message : "Database transaction rolled back";
      const rollbackMsg = `External ${spec.label} post succeeded (${result.platformPostId}), but atomic database finalization rolled back (${txMsg}). Automatic retry is disabled; reconcile status before any manual action.`;
      await recordAuditLog({
        actorId: actor.id,
        actorEmail: actor.email,
        action: "post.finalization_rolled_back",
        resourceType: "post",
        resourceId: post.id,
        details: rollbackMsg
      });
      return { ok: false, reason: "rolled_back", error: rollbackMsg };
    });
    if (!finalizeOutcome.ok) {
      if (finalizeOutcome.reason === "lock_lost") {
        await recordAuditLog({
          actorId: actor.id,
          actorEmail: actor.email,
          action: "post.publish_lock_lost",
          resourceType: "post",
          resourceId: post.id,
          details: `${finalizeOutcome.error} (${spec.label} returned ${result.platformPostId})`
        });
      }
      return { ok: false, postId: post.id, error: finalizeOutcome.error };
    }
    await syncAutoPublishSlotForPost(post.id).catch(() => {
    });
    if (post.auto_scheduled) {
      const pubNow = (/* @__PURE__ */ new Date()).toISOString();
      await db.run(
        `UPDATE auto_publish_config
           SET last_published_at = ?, last_worker_status = 'published', last_error = ''
           WHERE id = 'default'`,
        [pubNow]
      ).catch(() => {
      });
    }
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "post.published",
      resourceType: "post",
      resourceId: post.id,
      details: `Published to ${spec.label} (${account.display_name}) -> ${result.platformPostId}`
    });
    appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
    appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
    return {
      ok: true,
      postId: post.id,
      platformPostId: result.platformPostId,
      platformUrl: result.platformUrl
    };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : `Unknown ${spec.label} publishing error`;
    const isPlatformErr = err instanceof PlatformApiError;
    const isUncertainOutcome = !isPlatformErr || err.isUncertain;
    const canAutoRetry = isPlatformErr && !err.isPermanent && !err.isUncertain && Number(post.retry_count || 0) < 3;
    if (canAutoRetry) {
      const nextAttempt = Number(post.retry_count || 0) + 1;
      const delaySec = Math.min(
        900,
        Math.max(30, err.retryAfterSec ?? 60 * Math.pow(2, nextAttempt - 1))
      );
      const retryAt = new Date(Date.now() + delaySec * 1e3).toISOString();
      const scheduledRes = await db.run(
        `UPDATE posts
         SET status = 'scheduled',
             scheduled_at = ?,
             retry_count = ?,
             error_message = ?,
             publish_lock_token = '',
             publish_lock_owner = '',
             publish_lock_heartbeat_at = NULL,
             publish_lock_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
        [
          retryAt,
          nextAttempt,
          `Rate limited/transient ${spec.label} response (${rawMessage}). Retry #${nextAttempt} scheduled for ${retryAt}.`,
          (/* @__PURE__ */ new Date()).toISOString(),
          post.id,
          lockToken
        ]
      );
      if (scheduledRes.changes === 1) {
        await syncAutoPublishSlotForPost(post.id).catch(() => {
        });
        await recordAuditLog({
          actorId: actor.id,
          actorEmail: actor.email,
          action: "post.retry_scheduled",
          resourceType: "post",
          resourceId: post.id,
          details: `Scheduled retry #${nextAttempt} at ${retryAt} after transient error: ${rawMessage}`
        });
        return {
          ok: false,
          postId: post.id,
          error: `Transient ${spec.label} error; retry #${nextAttempt} scheduled in ${delaySec}s.`
        };
      }
    }
    const message = isUncertainOutcome ? `Uncertain ${spec.label} API outcome (${rawMessage}). Automatic retry is disabled; verify on ${spec.label} before retrying manually.` : rawMessage;
    await markPublishFailure(db, { ...post, platform }, account, actor, lockToken, message, {
      markAccountExpired: isPlatformErr && err.isTokenExpired
    });
    return { ok: false, postId: post.id, error: message };
  } finally {
    clearInterval(heartbeatTimer);
  }
}
async function finalizePublishedPost(db, input) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const platform = input.platform || "linkedin";
  const platformUrl = input.platformUrl || "";
  const metadataJson = JSON.stringify(input.metadata || {});
  return db.transaction(async (tx) => {
    const finalizeRes = await tx.run(
      `UPDATE posts
       SET status = 'published', account_id = ?, published_at = ?, platform_post_id = ?,
           platform_url = ?, error_message = '', is_paused = ?, publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [
        input.accountId,
        now,
        input.platformPostId,
        platformUrl,
        false,
        now,
        input.postId,
        input.lockToken
      ]
    );
    if (finalizeRes.changes !== 1) {
      return {
        ok: false,
        reason: "lock_lost",
        error: "Publishing lock was lost before finalization; verify on the target platform whether the post was published before retrying."
      };
    }
    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, platform_url, error_details,
         approved_by, metadata_json, published_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, '', ?, ?, ?, ?)`,
      [
        crypto6.randomUUID(),
        input.postId,
        input.accountId,
        platform,
        input.accountDisplayName,
        input.commentary,
        input.articleUrl,
        input.articleTitle,
        input.platformPostId,
        platformUrl,
        input.approvedBy,
        metadataJson,
        now,
        now
      ]
    );
    return { ok: true };
  });
}
async function markPublishFailure(db, post, account, actor, lockToken, errorMessage, options = {}) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const recorded = await db.transaction(async (tx) => {
    if (options.markAccountExpired) {
      await tx.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
        now,
        account.id
      ]);
    }
    const failRes = await tx.run(
      `UPDATE posts
       SET status = 'failed', error_message = ?, retry_count = ?,
           publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [errorMessage, Number(post.retry_count || 0) + 1, now, post.id, lockToken]
    );
    if (failRes.changes !== 1) {
      return false;
    }
    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, platform_url, error_details,
         approved_by, metadata_json, published_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'failed', '', '', ?, ?, '{}', ?, ?)`,
      [
        crypto6.randomUUID(),
        post.id,
        account.id,
        post.platform || "linkedin",
        account.display_name,
        post.content,
        post.article_url || "",
        post.article_title || "",
        errorMessage,
        post.approved_by || "",
        now,
        now
      ]
    );
    return true;
  });
  if (!recorded) {
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "post.publish_lock_lost",
      resourceType: "post",
      resourceId: post.id,
      details: `Publishing lock lost before recording failure: ${errorMessage}`
    });
    return;
  }
  await syncAutoPublishSlotForPost(post.id).catch(() => {
  });
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "post.publish_failed",
    resourceType: "post",
    resourceId: post.id,
    details: errorMessage
  });
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}

// server/housekeeping.ts
var HOUSEKEEPING_TIMEZONE = "Africa/Kigali";
var CATEGORY_RETENTION_PRIORITY = {
  sports: 400,
  entertainment: 300,
  politics: 200,
  business_tech: 100,
  other: 0
};
function mapConfigRow(row) {
  if (!row) {
    return {
      enabled: true,
      paused: false,
      runHourKigali: 3,
      runMinuteKigali: 0,
      draftRetentionDays: 14,
      failedRetentionDays: 30,
      articleRetentionDays: 21,
      targetActiveDrafts: 100,
      cleanUnusedUploads: true,
      vacuumEnabled: true,
      lastRunDate: "",
      lastRunAt: null,
      lastStatus: "idle",
      lastSummary: {},
      updatedBy: "",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  let parsedSummary = {};
  try {
    parsedSummary = JSON.parse(String(row["last_summary_json"] || "{}"));
  } catch {
    parsedSummary = {};
  }
  return {
    enabled: Boolean(row["enabled"]),
    paused: Boolean(row["paused"]),
    runHourKigali: Number(row["run_hour_kigali"] ?? 3),
    runMinuteKigali: Number(row["run_minute_kigali"] ?? 0),
    draftRetentionDays: Number(row["draft_retention_days"] ?? 14),
    failedRetentionDays: Number(row["failed_retention_days"] ?? 30),
    articleRetentionDays: Number(row["article_retention_days"] ?? 21),
    targetActiveDrafts: Number(row["target_active_drafts"] ?? 100),
    cleanUnusedUploads: Boolean(row["clean_unused_uploads"]),
    vacuumEnabled: Boolean(row["vacuum_enabled"]),
    lastRunDate: String(row["last_run_date"] || ""),
    lastRunAt: row["last_run_at"] ? String(row["last_run_at"]) : null,
    lastStatus: String(row["last_status"] || "idle"),
    lastSummary: parsedSummary,
    updatedBy: String(row["updated_by"] || ""),
    updatedAt: String(row["updated_at"] || "")
  };
}
function mapRunRow(row) {
  return {
    id: String(row["id"]),
    triggerType: String(row["trigger_type"] || "scheduled"),
    status: String(row["status"] || "completed"),
    startedAt: String(row["started_at"]),
    finishedAt: row["finished_at"] ? String(row["finished_at"]) : null,
    durationMs: Number(row["duration_ms"] ?? 0),
    expiredSessionsDeleted: Number(row["expired_sessions_deleted"] ?? 0),
    expiredOauthStatesDeleted: Number(row["expired_oauth_states_deleted"] ?? 0),
    staleLocksDeleted: Number(row["stale_locks_deleted"] ?? 0),
    draftsArchived: Number(row["drafts_archived"] ?? 0),
    duplicateDraftsArchived: Number(row["duplicate_drafts_archived"] ?? 0),
    failedDraftsArchived: Number(row["failed_drafts_archived"] ?? 0),
    articlesArchived: Number(row["articles_archived"] ?? 0),
    uploadsScanned: Number(row["uploads_scanned"] ?? 0),
    uploadsDeleted: Number(row["uploads_deleted"] ?? 0),
    bytesReclaimed: Number(row["bytes_reclaimed"] ?? 0),
    dbMaintenanceDetail: String(row["db_maintenance_detail"] || ""),
    notes: String(row["notes"] || ""),
    createdAt: String(row["created_at"] || "")
  };
}
async function getHousekeepingConfig() {
  const db = await getDb();
  const row = await db.get(
    `SELECT * FROM housekeeping_config WHERE id = 'default'`
  );
  if (row) return mapConfigRow(row);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `INSERT INTO housekeeping_config (id, updated_by, updated_at) VALUES ('default', 'system', ?)
     ON CONFLICT (id) DO NOTHING`,
    [now]
  );
  const seeded = await db.get(
    `SELECT * FROM housekeeping_config WHERE id = 'default'`
  );
  return mapConfigRow(seeded);
}
async function runHousekeepingNow(options = {}) {
  const db = await getDb();
  const config = await getHousekeepingConfig();
  const now = options.now ?? /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  const actor = options.actor ?? { id: "system-housekeeping", email: "housekeeping@newsplus.ink" };
  const triggerType = options.triggerType ?? "manual";
  const ownerToken = `${os2.hostname()}:${process.pid}:${crypto7.randomUUID()}`;
  const acquired = await acquireWorkerLock(db, "daily_housekeeping", ownerToken, 18e4);
  if (!acquired) {
    return {
      executed: false,
      skippedReason: "Daily housekeeping lock is currently held by another process."
    };
  }
  const runId = crypto7.randomUUID();
  const startMs = Date.now();
  let expiredSessionsDeleted = 0;
  let expiredOauthStatesDeleted = 0;
  let staleLocksDeleted = 0;
  let draftsArchived = 0;
  let duplicateDraftsArchived = 0;
  let failedDraftsArchived = 0;
  let articlesArchived = 0;
  let uploadsScanned = 0;
  let uploadsDeleted = 0;
  let bytesReclaimed = 0;
  let dbMaintenanceDetail = "";
  const notes = [];
  try {
    const sessRes = await db.run("DELETE FROM sessions WHERE expires_at <= ?", [nowIso]);
    expiredSessionsDeleted = sessRes.changes;
    const oauthRes = await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
    expiredOauthStatesDeleted = oauthRes.changes;
    const lockRes = await db.run(
      `DELETE FROM worker_locks WHERE expires_at <= ? AND lock_name <> 'daily_housekeeping'`,
      [nowIso]
    );
    staleLocksDeleted = lockRes.changes;
    const activeSlotPosts = await db.query(
      `SELECT DISTINCT post_id FROM auto_publish_slots
       WHERE post_id IS NOT NULL
         AND status IN ('planned', 'scheduled', 'pending_approval', 'paused', 'published')`
    );
    const protectedPostIds = new Set(activeSlotPosts.map((r) => String(r.post_id)));
    const archivePost = async (postId, preStatus, reason) => {
      if (protectedPostIds.has(postId)) return false;
      const res = await db.run(
        `UPDATE posts
         SET pre_archive_status = ?,
             archived_at = ?,
             archive_reason = ?,
             archived_by = ?,
             status = 'cancelled',
             is_paused = ?,
             scheduled_at = NULL,
             updated_at = ?
         WHERE id = ?
           AND archived_at IS NULL
           AND status IN ('draft', 'pending_approval', 'failed')
           AND publish_lock_token = ''`,
        [preStatus, nowIso, reason, actor.email, false, nowIso, postId]
      );
      if (res.changes > 0) {
        await syncAutoPublishSlotForPost(postId).catch(() => {
        });
        return true;
      }
      return false;
    };
    const draftCutoffIso = new Date(
      now.getTime() - config.draftRetentionDays * 24 * 60 * 60 * 1e3
    ).toISOString();
    const staleDrafts = await db.query(
      `SELECT id, status FROM posts
       WHERE archived_at IS NULL
         AND status IN ('draft', 'pending_approval')
         AND publish_lock_token = ''
         AND COALESCE(updated_at, created_at) < ?
       LIMIT 500`,
      [draftCutoffIso]
    );
    for (const row of staleDrafts) {
      if (await archivePost(row.id, row.status, "retention:stale-draft")) {
        draftsArchived += 1;
      }
    }
    const failedCutoffIso = new Date(
      now.getTime() - config.failedRetentionDays * 24 * 60 * 60 * 1e3
    ).toISOString();
    const staleFailed = await db.query(
      `SELECT id, status FROM posts
       WHERE archived_at IS NULL
         AND status = 'failed'
         AND publish_lock_token = ''
         AND COALESCE(updated_at, created_at) < ?
       LIMIT 500`,
      [failedCutoffIso]
    );
    for (const row of staleFailed) {
      if (await archivePost(row.id, row.status, "retention:stale-failed")) {
        failedDraftsArchived += 1;
      }
    }
    const activeArticlePosts = await db.query(
      `SELECT id, article_id, account_id, platform, status, updated_at, created_at
       FROM posts
       WHERE archived_at IS NULL
         AND article_id IS NOT NULL
         AND status <> 'cancelled'
       ORDER BY updated_at DESC, created_at DESC`
    );
    const strongTargets = /* @__PURE__ */ new Set();
    for (const p of activeArticlePosts) {
      if (!p.article_id) continue;
      if (["published", "scheduled", "approved", "publishing"].includes(p.status)) {
        strongTargets.add(`${p.article_id}:${p.account_id || p.platform}`);
      }
    }
    const seenDraftTargets = /* @__PURE__ */ new Set();
    for (const p of activeArticlePosts) {
      if (!p.article_id) continue;
      if (p.status !== "draft" && p.status !== "pending_approval") continue;
      const targetKey = `${p.article_id}:${p.account_id || p.platform}`;
      if (strongTargets.has(targetKey) || seenDraftTargets.has(targetKey)) {
        if (await archivePost(p.id, p.status, "dedup:superseded-draft")) {
          duplicateDraftsArchived += 1;
        }
      } else {
        seenDraftTargets.add(targetKey);
      }
    }
    const remainingDrafts = await db.query(
      `SELECT id, status, editorial_category, is_rwanda, created_at, updated_at
       FROM posts
       WHERE archived_at IS NULL
         AND status IN ('draft', 'pending_approval')
         AND publish_lock_token = ''`
    );
    const eligibleForCap = remainingDrafts.filter((d) => !protectedPostIds.has(d.id));
    if (remainingDrafts.length > config.targetActiveDrafts && eligibleForCap.length > 0) {
      const excessCount = remainingDrafts.length - config.targetActiveDrafts;
      const sortedLowestFirst = [...eligibleForCap].sort((a, b) => {
        const score = (row) => {
          const rwandaScore = Boolean(row.is_rwanda) ? 1e3 : 0;
          const cat = String(row.editorial_category || "other");
          const catScore = CATEGORY_RETENTION_PRIORITY[cat] ?? 0;
          return rwandaScore + catScore;
        };
        const diff = score(a) - score(b);
        if (diff !== 0) return diff;
        const aTime = new Date(a.updated_at || a.created_at).getTime();
        const bTime = new Date(b.updated_at || b.created_at).getTime();
        return aTime - bTime;
      });
      for (const candidate of sortedLowestFirst.slice(0, excessCount)) {
        if (await archivePost(candidate.id, candidate.status, "cap:target-active-drafts")) {
          draftsArchived += 1;
        }
      }
    }
    const articleCutoffIso = new Date(
      now.getTime() - config.articleRetentionDays * 24 * 60 * 60 * 1e3
    ).toISOString();
    const staleArticles = await db.query(
      `SELECT na.id
       FROM news_articles na
       WHERE na.archived_at IS NULL
         AND COALESCE(na.published_at, na.fetched_at) < ?
         AND NOT EXISTS (
           SELECT 1 FROM posts p
           WHERE p.article_id = na.id
             AND p.archived_at IS NULL
             AND p.status <> 'cancelled'
         )
       LIMIT 1000`,
      [articleCutoffIso]
    );
    for (const art of staleArticles) {
      const res = await db.run(
        `UPDATE news_articles
         SET archived_at = ?, archive_reason = 'retention:stale-article'
         WHERE id = ? AND archived_at IS NULL`,
        [nowIso, art.id]
      );
      articlesArchived += res.changes;
    }
    if (config.cleanUnusedUploads) {
      try {
        const uploadCleanup = await cleanupUnusedUploads();
        uploadsScanned = uploadCleanup.scanned;
        uploadsDeleted = uploadCleanup.deleted.length;
        bytesReclaimed = uploadCleanup.reclaimedBytes;
      } catch (err) {
        notes.push(`Upload cleanup warning: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const runVacuum = options.vacuumOverride !== void 0 ? options.vacuumOverride : config.vacuumEnabled;
    if (runVacuum) {
      const maint = await runSafeDbMaintenance(db);
      dbMaintenanceDetail = maint.detail;
    } else {
      dbMaintenanceDetail = "Skipped by configuration.";
    }
    const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);
    const notesStr = notes.join(" | ");
    await db.run(
      `INSERT INTO housekeeping_runs (
         id, trigger_type, status, started_at, finished_at, duration_ms,
         expired_sessions_deleted, expired_oauth_states_deleted, stale_locks_deleted,
         drafts_archived, duplicate_drafts_archived, failed_drafts_archived,
         articles_archived, uploads_scanned, uploads_deleted, bytes_reclaimed,
         db_maintenance_detail, notes, created_at
       ) VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        runId,
        triggerType,
        nowIso,
        finishedAt,
        durationMs,
        expiredSessionsDeleted,
        expiredOauthStatesDeleted,
        staleLocksDeleted,
        draftsArchived,
        duplicateDraftsArchived,
        failedDraftsArchived,
        articlesArchived,
        uploadsScanned,
        uploadsDeleted,
        bytesReclaimed,
        dbMaintenanceDetail,
        notesStr,
        finishedAt
      ]
    );
    const summaryPayload = {
      runId,
      triggerType,
      durationMs,
      expiredSessionsDeleted,
      expiredOauthStatesDeleted,
      staleLocksDeleted,
      draftsArchived,
      duplicateDraftsArchived,
      failedDraftsArchived,
      articlesArchived,
      uploadsScanned,
      uploadsDeleted,
      bytesReclaimed,
      dbMaintenanceDetail
    };
    await db.run(
      `UPDATE housekeeping_config
       SET last_run_date = ?,
           last_run_at = ?,
           last_status = 'completed',
           last_summary_json = ?,
           updated_at = ?
       WHERE id = 'default'`,
      [zoned.date, finishedAt, JSON.stringify(summaryPayload), finishedAt]
    );
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "housekeeping.completed",
      resourceType: "housekeeping_run",
      resourceId: runId,
      details: `trigger=${triggerType}, draftsArchived=${draftsArchived}, dupDrafts=${duplicateDraftsArchived}, failedArchived=${failedDraftsArchived}, articlesArchived=${articlesArchived}, sessions=${expiredSessionsDeleted}, oauthStates=${expiredOauthStatesDeleted}, uploadsDeleted=${uploadsDeleted}, bytesReclaimed=${bytesReclaimed}`,
      ipAddress: options.ipAddress ?? ""
    });
    appCache.clear();
    const saved = await db.get(
      `SELECT * FROM housekeeping_runs WHERE id = ?`,
      [runId]
    );
    return {
      executed: true,
      run: saved ? mapRunRow(saved) : void 0
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const failedAt = (/* @__PURE__ */ new Date()).toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);
    await db.run(
      `INSERT INTO housekeeping_runs (
           id, trigger_type, status, started_at, finished_at, duration_ms,
           notes, created_at
         ) VALUES (?, ?, 'failed', ?, ?, ?, ?, ?)`,
      [runId, triggerType, nowIso, failedAt, durationMs, errMsg, failedAt]
    ).catch(() => {
    });
    await db.run(
      `UPDATE housekeeping_config
         SET last_run_at = ?, last_status = 'failed', last_summary_json = ?, updated_at = ?
         WHERE id = 'default'`,
      [failedAt, JSON.stringify({ error: errMsg, runId }), failedAt]
    ).catch(() => {
    });
    throw err;
  } finally {
    await releaseWorkerLock(db, "daily_housekeeping", ownerToken).catch(() => {
    });
  }
}
async function runDailyHousekeepingIfDue(options = {}) {
  const config = await getHousekeepingConfig();
  if (!config.enabled) {
    return { executed: false, skippedReason: "Housekeeping is disabled." };
  }
  if (config.paused) {
    return { executed: false, skippedReason: "Housekeeping is paused." };
  }
  const now = options.now ?? /* @__PURE__ */ new Date();
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  if (config.lastRunDate === zoned.date) {
    return { executed: false, skippedReason: `Already executed today (${zoned.date}).` };
  }
  const [hhStr, mmStr] = zoned.time.split(":");
  const currentMinuteOfDay = Number(hhStr || 0) * 60 + Number(mmStr || 0);
  const targetMinuteOfDay = config.runHourKigali * 60 + config.runMinuteKigali;
  if (currentMinuteOfDay < targetMinuteOfDay) {
    return {
      executed: false,
      skippedReason: `Scheduled Kigali window (${String(config.runHourKigali).padStart(2, "0")}:${String(config.runMinuteKigali).padStart(2, "0")} EAT) not reached yet.`
    };
  }
  return runHousekeepingNow({
    now,
    triggerType: "scheduled"
  });
}

// server/settingsStore.ts
var ENCRYPTED_DB_SECRET_KEYS = /* @__PURE__ */ new Set([
  "LINKEDIN_CLIENT_SECRET",
  "FACEBOOK_APP_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "TIKTOK_CLIENT_SECRET",
  "SESSION_SECRET"
]);
var ADMIN_SETTINGS_CATALOG = [
  {
    key: "APP_URL",
    label: "Application URL (APP_URL)",
    description: "Canonical origin used for LinkedIn OAuth redirect callbacks (<APP_URL>/auth/callback) and CSRF origin checks.",
    group: "runtime",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    placeholders: ["MY_APP_URL"]
  },
  {
    key: "SQLITE_PATH",
    label: "SQLite Database Path (SQLITE_PATH)",
    description: "Filesystem location for the local SQLite database file (when DATABASE_URL is not set). Changes require an application restart.",
    group: "runtime",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: true,
    requiresConfirmation: true,
    defaultValue: "./data/newsplus_publisher.db"
  },
  {
    key: "LINKEDIN_CLIENT_ID",
    label: "LinkedIn App Client ID (LINKEDIN_CLIENT_ID)",
    description: "OAuth 2.0 Client ID from your Rebero / News+ app in the LinkedIn Developer Portal.",
    group: "linkedin",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "LINKEDIN_CLIENT_SECRET",
    label: "LinkedIn App Client Secret (LINKEDIN_CLIENT_SECRET)",
    description: "OAuth 2.0 Client Secret encrypted at rest using AES-256-GCM. Never exposed back to the browser.",
    group: "linkedin",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "LINKEDIN_API_VERSION",
    label: "LinkedIn API Version (LINKEDIN_API_VERSION)",
    description: "Monthly YYYYMM version header sent to /rest/posts and /rest/images (validated against LinkedIn 12-month lifecycle).",
    group: "linkedin",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: DEFAULT_LINKEDIN_API_VERSION
  },
  {
    key: "FACEBOOK_APP_ID",
    label: "Meta App ID (FACEBOOK_APP_ID)",
    description: "Meta for Developers App ID powering both Facebook Pages OAuth and Instagram Graph API publishing.",
    group: "meta",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "FACEBOOK_APP_SECRET",
    label: "Meta App Secret (FACEBOOK_APP_SECRET)",
    description: "Meta App Secret encrypted with AES-256-GCM at rest. Used for short-to-long-lived Graph token exchange.",
    group: "meta",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "META_GRAPH_API_VERSION",
    label: "Meta Graph API Version (META_GRAPH_API_VERSION)",
    description: "Version prefix for graph.facebook.com endpoints (e.g. v22.0) used by Facebook Pages & Instagram Graph.",
    group: "meta",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: "v22.0"
  },
  {
    key: "GOOGLE_CLIENT_ID",
    label: "Google OAuth Client ID (GOOGLE_CLIENT_ID)",
    description: "Google Cloud OAuth 2.0 Web Client ID with YouTube Data API v3 enabled.",
    group: "youtube",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "GOOGLE_CLIENT_SECRET",
    label: "Google OAuth Client Secret (GOOGLE_CLIENT_SECRET)",
    description: "Google Cloud OAuth Client Secret encrypted at rest for YouTube uploads and offline refresh tokens.",
    group: "youtube",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "YOUTUBE_APP_AUDITED",
    label: "YouTube Compliance Audit Approved (YOUTUBE_APP_AUDITED)",
    description: 'Set to "true" ONLY after Google Cloud OAuth verification & YouTube API Services Compliance Audit approves public/unlisted uploads. Defaults to "false" (private only).',
    group: "youtube",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    defaultValue: "false"
  },
  {
    key: "TIKTOK_CLIENT_KEY",
    label: "TikTok Client Key (TIKTOK_CLIENT_KEY)",
    description: "TikTok Developer Portal Client Key with Login Kit and Content Posting API enabled.",
    group: "tiktok",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "TIKTOK_CLIENT_SECRET",
    label: "TikTok Client Secret (TIKTOK_CLIENT_SECRET)",
    description: "TikTok Developer Client Secret encrypted at rest for PKCE token exchange and refresh.",
    group: "tiktok",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "TIKTOK_APP_AUDITED",
    label: "TikTok Content Posting Audit Approved (TIKTOK_APP_AUDITED)",
    description: 'Set to "true" ONLY after TikTok Login Kit & Content Posting API Audit approves public posting. Defaults to "false" (strictly locked to SELF_ONLY).',
    group: "tiktok",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    defaultValue: "false"
  },
  {
    key: "SESSION_SECRET",
    label: "Session Signing Secret (SESSION_SECRET)",
    description: "HMAC signing key (32+ characters) for session cookies. Rotating immediately invalidates previous active sessions.",
    group: "security",
    isSecret: true,
    canGenerate: true,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true
  },
  {
    key: "TOKEN_ENCRYPTION_KEY",
    label: "Token Encryption Key \u2014 DEK (TOKEN_ENCRYPTION_KEY)",
    description: "32-byte AES-256-GCM key protecting LinkedIn OAuth tokens and stored secrets. Wrapped independently by a persistent KEK and atomically re-encrypted during rotation.",
    group: "security",
    isSecret: true,
    canGenerate: true,
    canReset: false,
    requiresRestartOnChange: false,
    requiresConfirmation: true
  },
  {
    key: "NEWSPLUS_API_BASE",
    label: "News+ API Endpoint (NEWSPLUS_API_BASE)",
    description: "Base URL for syncing News+ articles (/api/articles) and generating canonical article links.",
    group: "services",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: "https://newsplus.ink"
  },
  {
    key: "ADMIN_EMAIL",
    label: "Primary Administrator Email (ADMIN_EMAIL)",
    description: "Primary administrator email identity used for workspace login and governance approvals.",
    group: "admin_access",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: "reberoedu@gmail.com"
  },
  {
    key: "ADMIN_PASSCODE",
    label: "Administrator Passcode (ADMIN_PASSCODE)",
    description: "Primary administrator login passcode stored exclusively as a salted scrypt hash. Never stored or displayed in plaintext.",
    group: "admin_access",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  }
];
var CATALOG_BY_KEY = new Map(
  ADMIN_SETTINGS_CATALOG.map((m) => [m.key, m])
);
function isValidAdminSettingKey(key) {
  return CATALOG_BY_KEY.has(key);
}
async function hydrateRuntimeConfigCache() {
  const db = await getDb();
  const rows = await db.query("SELECT key, value, is_secret, source, updated_by, updated_at FROM system_settings");
  const prevActiveSqlitePath = getActiveSqlitePath();
  clearAllRuntimeOverrides();
  if (prevActiveSqlitePath) {
    setActiveSqlitePath(prevActiveSqlitePath);
  }
  const encKey = getEffectiveEncryptionKeyBuffer();
  for (const row of rows) {
    if (!isValidAdminSettingKey(row.key)) continue;
    if (row.key === "TOKEN_ENCRYPTION_KEY" || row.key === "SQLITE_PATH") {
      continue;
    }
    if (row.key === "ADMIN_PASSCODE") {
      if (row.value && row.value.startsWith("scrypt:")) {
        setRuntimeOverride("ADMIN_PASSCODE", {
          value: row.value,
          source: "admin",
          updatedAt: row.updated_at || null,
          updatedBy: row.updated_by || ""
        });
      }
      continue;
    }
    if (ENCRYPTED_DB_SECRET_KEYS.has(row.key)) {
      if (!row.value) continue;
      try {
        const plain = decryptWithKey(row.value, encKey, "v1");
        setRuntimeOverride(row.key, {
          value: plain,
          source: "admin",
          updatedAt: row.updated_at || null,
          updatedBy: row.updated_by || ""
        });
      } catch {
        console.warn(
          `[News+ Social Publisher] Could not decrypt stored admin setting ${row.key} with active DEK.`
        );
      }
      continue;
    }
    setRuntimeOverride(row.key, {
      value: row.value,
      source: "admin",
      updatedAt: row.updated_at || null,
      updatedBy: row.updated_by || ""
    });
  }
  markRuntimeCacheHydrated(true);
}

// server/worker.ts
var globalWorker = globalThis;
function getWorkerTelemetrySnapshot() {
  const mem = process.memoryUsage();
  const metrics = globalWorker.__workerMetrics ?? {
    totalTicks: 0,
    lastTickAt: null,
    lastTickDurationMs: null,
    lastTickStatus: "idle"
  };
  return {
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    heapTotalBytes: mem.heapTotal,
    externalBytes: mem.external,
    totalTicks: metrics.totalTicks,
    lastTickAt: metrics.lastTickAt,
    lastTickDurationMs: metrics.lastTickDurationMs,
    lastTickStatus: metrics.lastTickStatus
  };
}
async function runWorkerTick(options = {}) {
  if (globalWorker.__workerRunning) {
    return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0, expiredCatchup: 0 };
  }
  globalWorker.__workerRunning = true;
  const tickStartMs = Date.now();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let recoveredLocks = 0;
  let expiredCatchup = 0;
  const ownerToken = `${os3.hostname()}:${process.pid}:${crypto8.randomUUID()}`;
  let acquiredDbLock = false;
  let tickFinalStatus = "idle";
  try {
    const db = await getDb();
    if (!isRuntimeCacheHydrated()) {
      await hydrateRuntimeConfigCache();
    }
    acquiredDbLock = await acquireWorkerLock(db, "worker_tick", ownerToken, 9e4);
    if (!acquiredDbLock) {
      return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0, expiredCatchup: 0 };
    }
    const now = options.now ?? /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    await db.run("DELETE FROM sessions WHERE expires_at <= ?", [nowIso]);
    await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
    await db.run(
      `UPDATE auto_publish_config
       SET last_worker_tick_at = ?, last_worker_status = 'running'
       WHERE id = 'default'`,
      [nowIso]
    );
    const legacyCutoff = new Date(nowMs - 5 * 60 * 1e3).toISOString();
    const stalePosts = await db.query(
      `SELECT id, publish_lock_token, publish_lock_owner
       FROM posts
       WHERE status = 'publishing'
         AND (
           (publish_lock_expires_at IS NOT NULL AND publish_lock_expires_at <= ?)
           OR (publish_lock_expires_at IS NULL AND updated_at <= ?)
         )`,
      [nowIso, legacyCutoff]
    );
    for (const stale of stalePosts) {
      const recoveryMsg = "Publication lease expired after worker interruption. Verify on target platform before retrying to avoid duplicate posts.";
      const res = await db.run(
        `UPDATE posts
         SET status = 'failed',
             error_message = ?,
             publish_lock_token = '',
             publish_lock_owner = '',
             publish_lock_heartbeat_at = NULL,
             publish_lock_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
        [recoveryMsg, nowIso, stale.id, stale.publish_lock_token]
      );
      if (res.changes > 0) {
        recoveredLocks += 1;
        await syncAutoPublishSlotForPost(stale.id);
        await recordAuditLog({
          actorId: "system-worker",
          actorEmail: "scheduler@newsplus.ink",
          action: "post.lock_recovered",
          resourceType: "post",
          resourceId: stale.id,
          details: `${recoveryMsg} (previous owner: ${stale.publish_lock_owner || "unknown"})`
        });
      }
    }
    let autoConfig = await getAutoPublishConfig();
    let plannerError = "";
    if (autoConfig.enabled && !autoConfig.paused) {
      try {
        await planDailyAutoPublish({ referenceDate: now });
        autoConfig = await getAutoPublishConfig();
      } catch (err) {
        plannerError = err instanceof Error ? err.message : String(err);
        console.warn("Auto-publish planner skipped:", plannerError);
        await db.run(
          `UPDATE auto_publish_config
           SET last_error = ?, last_worker_status = 'error', updated_at = ?
           WHERE id = 'default'`,
          [plannerError, nowIso]
        );
      }
    }
    const dueManualPosts = await db.query(
      `SELECT id FROM posts
       WHERE status = 'scheduled'
         AND scheduled_at IS NOT NULL
         AND scheduled_at <= ?
         AND publish_lock_token = ''
         AND is_paused = ?
         AND auto_scheduled = ?
       ORDER BY scheduled_at ASC
       LIMIT 10`,
      [nowIso, false, false]
    );
    for (const row of dueManualPosts) {
      processed += 1;
      const result = await executePublishPost(row.id, {
        id: "system-worker",
        email: "scheduler@newsplus.ink"
      });
      if (result.ok) succeeded += 1;
      else failed += 1;
    }
    let autoPublishedThisTick = 0;
    if (!autoConfig.paused) {
      const dueAutoPosts = await db.query(
        `SELECT id, scheduled_at FROM posts
         WHERE status = 'scheduled'
           AND scheduled_at IS NOT NULL
           AND scheduled_at <= ?
           AND publish_lock_token = ''
           AND is_paused = ?
           AND auto_scheduled = ?
         ORDER BY scheduled_at ASC
         LIMIT 100`,
        [nowIso, false, true]
      );
      const catchupMaxAgeMs = autoConfig.catchupMaxAgeMinutes > 0 ? autoConfig.catchupMaxAgeMinutes * 6e4 : 0;
      const freshDueAutoPosts = [];
      for (const row of dueAutoPosts) {
        const scheduledMs = new Date(row.scheduled_at).getTime();
        if (catchupMaxAgeMs > 0 && Number.isFinite(scheduledMs) && nowMs - scheduledMs > catchupMaxAgeMs) {
          const expireMsg = `Missed scheduled slot exceeded ${autoConfig.catchupMaxAgeMinutes}-minute catch-up window.`;
          const cancelRes = await db.run(
            `UPDATE posts
             SET status = 'cancelled',
                 error_message = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'scheduled' AND publish_lock_token = ''`,
            [expireMsg, nowIso, row.id]
          );
          if (cancelRes.changes > 0) {
            expiredCatchup += 1;
            await syncAutoPublishSlotForPost(row.id);
            await db.run(
              `UPDATE auto_publish_slots
               SET status = 'skipped', reason = ?, updated_at = ?
               WHERE post_id = ?`,
              [expireMsg, nowIso, row.id]
            );
          }
          continue;
        }
        freshDueAutoPosts.push(row);
      }
      if (freshDueAutoPosts.length > 0) {
        const lastAutoRow = await db.get(
          `SELECT MAX(published_at) as last_pub
           FROM posts
           WHERE auto_scheduled = ? AND status = 'published' AND published_at IS NOT NULL`,
          [true]
        );
        const candidatesMs = [
          autoConfig.lastPublishedAt ? new Date(autoConfig.lastPublishedAt).getTime() : NaN,
          lastAutoRow?.last_pub ? new Date(lastAutoRow.last_pub).getTime() : NaN
        ].filter((v) => Number.isFinite(v));
        const lastAutoPubMs = candidatesMs.length > 0 ? Math.max(...candidatesMs) : null;
        const minSpacingMs = Math.max(1, autoConfig.publishIntervalMinutes - 2) * 6e4;
        const maxPerRun = Math.max(1, autoConfig.maxCatchupPerRun);
        let spacingOk = lastAutoPubMs === null || nowMs - lastAutoPubMs >= minSpacingMs;
        for (const row of freshDueAutoPosts) {
          if (autoPublishedThisTick >= maxPerRun) break;
          if (!spacingOk) break;
          processed += 1;
          autoPublishedThisTick += 1;
          const result = await executePublishPost(row.id, {
            id: "system-worker",
            email: "scheduler@newsplus.ink"
          });
          if (result.ok) {
            succeeded += 1;
            spacingOk = maxPerRun > 1;
          } else {
            failed += 1;
            break;
          }
        }
      }
    }
    if (!options.skipNewsSync) {
      const lastSync = globalWorker.__lastNewsSyncAt ?? 0;
      const syncIntervalMs = autoConfig.enabled && !autoConfig.paused ? 15 * 60 * 1e3 : 30 * 60 * 1e3;
      if (lastSync === 0 || nowMs - lastSync >= syncIntervalMs) {
        globalWorker.__lastNewsSyncAt = nowMs;
        const settings = await loadAppSettings();
        if (settings.auto_fetch_newsplus || autoConfig.enabled && !autoConfig.paused) {
          try {
            await syncNewsPlusArticles(50, autoConfig.approvedRssFeeds);
            if (settings.auto_draft_top_articles && !autoConfig.enabled) {
              const fresh = await db.query(
                `SELECT id FROM news_articles WHERE status = 'new' ORDER BY published_at DESC LIMIT 2`
              );
              for (const art of fresh) {
                await createDraftFromNewsArticle({
                  articleId: art.id,
                  actorId: "system-worker",
                  actorEmail: "automation@newsplus.ink",
                  useAi: false
                });
              }
            }
          } catch (err) {
            console.warn("Background News+ sync skipped:", err instanceof Error ? err.message : err);
          }
        }
        try {
          await cleanupUnusedUploads();
        } catch (err) {
          console.warn("Upload cleanup skipped:", err instanceof Error ? err.message : err);
        }
      }
    }
    const finalStatus = plannerError ? "error" : autoConfig.paused ? "paused" : !autoConfig.enabled ? "disabled" : succeeded > 0 ? "published" : "idle";
    tickFinalStatus = finalStatus;
    await db.run(
      `UPDATE auto_publish_config
       SET last_worker_tick_at = ?, last_worker_status = ?
       WHERE id = 'default'`,
      [nowIso, finalStatus]
    );
    try {
      await runDailyHousekeepingIfDue({ now });
    } catch (hkErr) {
      console.warn("Daily housekeeping check skipped:", hkErr instanceof Error ? hkErr.message : hkErr);
    }
    if (recoveredLocks > 0 || expiredCatchup > 0 || processed > 0) {
      appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
      appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
      appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
    }
    appCache.pruneExpired(nowMs);
  } catch (err) {
    tickFinalStatus = "error";
    throw err;
  } finally {
    const prev = globalWorker.__workerMetrics ?? {
      totalTicks: 0,
      lastTickAt: null,
      lastTickDurationMs: null,
      lastTickStatus: "idle"
    };
    globalWorker.__workerMetrics = {
      totalTicks: prev.totalTicks + 1,
      lastTickAt: (/* @__PURE__ */ new Date()).toISOString(),
      lastTickDurationMs: Math.max(1, Date.now() - tickStartMs),
      lastTickStatus: tickFinalStatus
    };
    if (acquiredDbLock) {
      try {
        const db = await getDb();
        await releaseWorkerLock(db, "worker_tick", ownerToken);
      } catch {
      }
    }
    globalWorker.__workerRunning = false;
  }
  return { processed, succeeded, failed, recoveredLocks, expiredCatchup };
}
function startBackgroundWorker() {
  if (globalWorker.__workerTimer) return;
  setTimeout(() => {
    void runWorkerTick();
  }, 5e3);
  globalWorker.__workerTimer = setInterval(() => {
    void runWorkerTick();
  }, 3e4);
}
if (process.argv.includes("--once")) {
  runWorkerTick().then(async (stats) => {
    console.log("Worker tick complete:", JSON.stringify(stats));
    await closeDb();
    process.exit(0);
  }).catch((err) => {
    console.error("Worker tick error:", err);
    process.exit(1);
  });
}
export {
  getWorkerTelemetrySnapshot,
  runWorkerTick,
  startBackgroundWorker
};
