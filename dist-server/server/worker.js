// server/worker.ts
import "dotenv/config";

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
function getEffectiveLinkedInCredentials() {
  return {
    clientId: resolveSettingValue("LINKEDIN_CLIENT_ID").value,
    clientSecret: resolveSettingValue("LINKEDIN_CLIENT_SECRET").value
  };
}
function getEffectiveLinkedInApiVersionRaw() {
  return resolveSettingValue("LINKEDIN_API_VERSION", [], "202611").value;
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
function getEffectiveGeminiApiKey() {
  return resolveSettingValue("GEMINI_API_KEY", ["MY_GEMINI_API_KEY"]).value;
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
    this.pool = poolOverride ?? new Pool({
      connectionString,
      ssl: process.env["PGSSL"] === "disable" ? false : process.env["NODE_ENV"] === "production" ? { rejectUnauthorized: false } : false
    });
  }
  async query(sql, params = []) {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return res.rows;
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
        return res.rows;
      },
      get: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return res.rows[0];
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
    try {
      await db.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.run("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
      });
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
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
async function getDb() {
  if (globalDb.__newsplusDb) return globalDb.__newsplusDb;
  if (globalDb.__newsplusDbInit) return globalDb.__newsplusDbInit;
  globalDb.__newsplusDbInit = (async () => {
    const pgUrl = process.env["DATABASE_URL"]?.trim();
    let client;
    if (pgUrl) {
      client = new PostgresDbClient(pgUrl);
      setActiveSqlitePath(void 0);
    } else {
      const configured = getConfiguredSqlitePath().value || "./data/newsplus_publisher.db";
      const resolvedSqlitePath = path2.resolve(process.cwd(), configured);
      client = await SqliteDbClient.open(resolvedSqlitePath);
      setActiveSqlitePath(resolvedSqlitePath);
    }
    await runMigrations(client);
    globalDb.__newsplusDb = client;
    return client;
  })();
  return globalDb.__newsplusDbInit;
}
async function closeDb() {
  if (globalDb.__newsplusDb) {
    await globalDb.__newsplusDb.close();
    globalDb.__newsplusDb = void 0;
  }
  globalDb.__newsplusDbInit = void 0;
  setActiveSqlitePath(void 0);
}

// server/newsplus.ts
import crypto3 from "node:crypto";

// server/ai.ts
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
var GEMINI_MODEL_NAME = "gemini-4-hydrogen";
function getAiClient(overrideApiKey) {
  const apiKey = (overrideApiKey !== void 0 ? overrideApiKey : getEffectiveGeminiApiKey()).trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add your Gemini API key in Admin Settings or Secrets to use AI Content Studio."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 1e4,
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
async function generateLinkedInDraftFromArticle(input) {
  const ai = getAiClient();
  const prompt = [
    `Write an authoritative, engaging LinkedIn post for Julius Musoni / News+ based on this news article.`,
    `Tone: ${input.tone || "editorial executive insight"}.`,
    `Headline: ${input.title}`,
    `Summary: ${input.summary || "No summary provided."}`,
    `Category: ${input.category || "News"} | Region: ${input.region || "Global"} | Source: ${input.publisherName || "News+"}`,
    `Canonical News+ Link (MUST include in the post text): ${input.articleUrl}`,
    `Requirements:`,
    `- Strong opening hook (1-2 lines, no emojis overload, zero clickbait).`,
    `- Concise analytical takeaway in 2 short paragraphs.`,
    `- Clear call-to-action with the News+ article URL included verbatim.`,
    `- Provide 3-5 relevant LinkedIn hashtags separately in the hashtags array.`
  ].join("\n");
  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction: "You are a senior digital editorial strategist for News+ (Rebero Incorporated Tech Ltd). Write crisp, factual, high-signal LinkedIn posts without hype or hallucinated claims.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          content: {
            type: Type.STRING,
            description: "The LinkedIn post body text including the News+ URL."
          },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "3 to 5 relevant hashtags without spaces."
          }
        },
        required: ["content", "hashtags"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  if (!parsed.content) {
    throw new Error("Gemini returned an empty post draft.");
  }
  return {
    content: parsed.content.trim(),
    hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags : []
  };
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

// server/security.ts
import crypto2 from "node:crypto";
function encryptSecret(plaintext) {
  return encryptWithKey(plaintext, getEffectiveEncryptionKeyBuffer(), "v1");
}
function decryptSecret(ciphertext) {
  return decryptWithKey(ciphertext, getEffectiveEncryptionKeyBuffer(), "v1");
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

// server/newsplus.ts
function getNewsPlusBaseUrl() {
  return getEffectiveNewsPlusBaseUrl();
}
function decodeHtmlEntities(input) {
  return input.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10))).replace(/\s+/g, " ").trim();
}
async function syncNewsPlusArticles(limit = 25) {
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
  let inserted = 0;
  let updated = 0;
  for (const raw of rawArticles) {
    if (!raw.id || !raw.title) continue;
    const articleUrl = `${baseUrl}/article/${encodeURIComponent(raw.id)}`;
    const cleanTitle = decodeHtmlEntities(raw.title);
    const summary = decodeHtmlEntities(raw.summaryMedium || raw.summaryShort || raw.summaryDetailed || "");
    const imageUrl = (raw.featuredImage || "").trim();
    const category = (raw.category || "News").trim();
    const region = (raw.region || "Global").trim();
    const publisherName = (raw.mainPublisher?.name || "News+").trim();
    const publishedAt = raw.publishedAt ? new Date(raw.publishedAt).toISOString() : (/* @__PURE__ */ new Date()).toISOString();
    const existing = await db.get(
      "SELECT id FROM news_articles WHERE external_id = ?",
      [raw.id]
    );
    if (existing) {
      await db.run(
        `UPDATE news_articles
         SET title = ?, article_url = ?, original_url = ?, summary = ?, image_url = ?,
             category = ?, region = ?, publisher_name = ?, published_at = ?, fetched_at = ?
         WHERE id = ?`,
        [
          cleanTitle,
          articleUrl,
          raw.originalUrl || "",
          summary,
          imageUrl,
          category,
          region,
          publisherName,
          publishedAt,
          (/* @__PURE__ */ new Date()).toISOString(),
          existing.id
        ]
      );
      updated += 1;
    } else {
      await db.run(
        `INSERT INTO news_articles (
           id, external_id, title, article_url, original_url, summary, image_url,
           category, region, publisher_name, published_at, fetched_at, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
        [
          crypto3.randomUUID(),
          raw.id,
          cleanTitle,
          articleUrl,
          raw.originalUrl || "",
          summary,
          imageUrl,
          category,
          region,
          publisherName,
          publishedAt,
          (/* @__PURE__ */ new Date()).toISOString()
        ]
      );
      inserted += 1;
    }
  }
  return { fetched: rawArticles.length, inserted, updated };
}
async function createDraftFromNewsArticle(params) {
  const db = await getDb();
  const article = await db.get("SELECT * FROM news_articles WHERE id = ?", [params.articleId]);
  if (!article) {
    throw new Error("News+ article not found");
  }
  const existingPost = await db.get(
    `SELECT id, status FROM posts WHERE article_id = ? AND status <> 'cancelled' LIMIT 1`,
    [article.id]
  );
  if (existingPost) {
    return { postId: existingPost.id, duplicate: true };
  }
  let content = "";
  let hashtags = [];
  if (params.useAi) {
    const aiDraft = await generateLinkedInDraftFromArticle({
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      tone: params.tone || "editorial"
    });
    content = aiDraft.content;
    hashtags = normalizeHashtags(aiDraft.hashtags);
  } else {
    const cleanSummary = article.summary ? `${article.summary.replace(/\s+/g, " ").trim()}

` : "";
    content = `${article.title}

${cleanSummary}Read the full report on News+: ${article.article_url}`;
    hashtags = normalizeHashtags([
      "NewsPlus",
      article.category || "WorldNews",
      article.region || "Africa"
    ]);
  }
  if (!content.includes(article.article_url)) {
    content = `${content.trim()}

Read full coverage on News+: ${article.article_url}`;
  }
  let targetAccountId = params.accountId ?? null;
  if (!targetAccountId) {
    const defaultAcc = await db.get(
      `SELECT id FROM social_accounts WHERE platform = 'linkedin' AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`
    );
    targetAccountId = defaultAcc?.id ?? null;
  }
  const postId = crypto3.randomUUID();
  const idempotencyKey = `article-${article.external_id}-${crypto3.randomBytes(6).toString("hex")}`;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, article_id,
       article_url, article_title, article_summary, article_image_url,
       account_id, platform, status, ai_generated, approval_required,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, 'linkedin', 'draft', ?, 1, ?, ?, ?, ?)`,
    [
      postId,
      article.title,
      content,
      JSON.stringify(hashtags),
      article.id,
      article.article_url,
      article.title,
      article.summary,
      article.image_url,
      targetAccountId,
      params.useAi ? 1 : 0,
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
    action: params.useAi ? "article.ai_draft_created" : "article.draft_created",
    resourceType: "post",
    resourceId: postId,
    details: `Article: ${article.title}`
  });
  return { postId, duplicate: false };
}

// server/publisher.ts
import crypto4 from "node:crypto";
import fs3 from "node:fs";
import os from "node:os";
import path3 from "node:path";

// server/oauthHelpers.ts
var STATE_TTL_MS = 10 * 60 * 1e3;

// server/linkedin.ts
var LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
var LINKEDIN_POSTS_URL = "https://api.linkedin.com/rest/posts";
var LINKEDIN_IMAGES_INIT_URL = "https://api.linkedin.com/rest/images?action=initializeUpload";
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
async function fetchExternalImageBuffer(imageUrl) {
  try {
    const parsed = validateExternalHttpUrl(imageUrl);
    const resp = await fetch(parsed.toString(), {
      signal: AbortSignal.timeout(1e4),
      headers: { Accept: "image/jpeg,image/png,image/gif" }
    });
    if (!resp.ok) return null;
    const rawCt = (resp.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
    if (!["image/jpeg", "image/jpg", "image/png", "image/gif"].includes(rawCt)) {
      return null;
    }
    const arr = await resp.arrayBuffer();
    if (arr.byteLength === 0 || arr.byteLength > 8 * 1024 * 1024) return null;
    return { buffer: Buffer.from(arr), mimeType: rawCt === "image/jpg" ? "image/jpeg" : rawCt };
  } catch {
    return null;
  }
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

// server/publisher.ts
var UPLOADS_DIR = path3.resolve(process.cwd(), "data", "uploads");
var DEFAULT_PUBLISH_LEASE_MS = 12e4;
var PUBLISH_HEARTBEAT_INTERVAL_MS = 3e4;
function getUploadsDir() {
  if (!fs3.existsSync(UPLOADS_DIR)) {
    fs3.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  return UPLOADS_DIR;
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
  const ext = path3.extname(filename).toLowerCase();
  const mimeType = ext === ".png" ? "image/png" : ext === ".gif" ? "image/gif" : "image/jpeg";
  return { buffer, mimeType };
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
  const account = post.account_id ? await db.get("SELECT * FROM social_accounts WHERE id = ?", [post.account_id]) : await db.get(
    `SELECT * FROM social_accounts WHERE platform = 'linkedin' AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`
  );
  if (!account || account.status === "disconnected") {
    return {
      ok: false,
      postId,
      error: "No connected LinkedIn account. Connect your LinkedIn profile in Accounts before publishing."
    };
  }
  if (account.status === "expired") {
    return {
      ok: false,
      postId,
      error: "LinkedIn access token has expired. Reconnect your LinkedIn account to resume publishing."
    };
  }
  const lockToken = crypto4.randomUUID();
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
        post,
        account,
        actor,
        lockToken,
        "Stored OAuth token could not be decrypted."
      );
      return { ok: false, postId, error: "Stored OAuth token could not be decrypted." };
    }
    if (account.token_expires_at && new Date(account.token_expires_at).getTime() <= Date.now() + 5 * 60 * 1e3) {
      if (account.encrypted_refresh_token) {
        try {
          const refreshPlain = decryptSecret(account.encrypted_refresh_token);
          const refreshed = await refreshLinkedInToken(refreshPlain);
          accessToken = refreshed.access_token;
          const newExpires = new Date(Date.now() + refreshed.expires_in * 1e3).toISOString();
          await db.run(
            `UPDATE social_accounts
             SET encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?, status = 'connected', updated_at = ?
             WHERE id = ?`,
            [
              encryptSecret(refreshed.access_token),
              refreshed.refresh_token ? encryptSecret(refreshed.refresh_token) : account.encrypted_refresh_token,
              newExpires,
              (/* @__PURE__ */ new Date()).toISOString(),
              account.id
            ]
          );
        } catch {
          await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
            (/* @__PURE__ */ new Date()).toISOString(),
            account.id
          ]);
          const msg = "LinkedIn access token expired and refresh failed. Please reconnect LinkedIn.";
          await markPublishFailure(db, post, account, actor, lockToken, msg);
          return { ok: false, postId, error: msg };
        }
      } else {
        await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
          (/* @__PURE__ */ new Date()).toISOString(),
          account.id
        ]);
        const msg = "LinkedIn access token expired. Please reconnect your LinkedIn account.";
        await markPublishFailure(db, post, account, actor, lockToken, msg);
        return { ok: false, postId, error: msg };
      }
    }
    const hashtags = JSON.parse(post.hashtags_json || "[]");
    const mediaUrls = JSON.parse(post.media_urls_json || "[]");
    const commentary = buildLinkedInCommentary(post.content, hashtags, post.article_url);
    const images = [];
    for (const url of mediaUrls.slice(0, 20)) {
      const local = loadLocalUploadBuffer(url);
      if (local) {
        images.push({ ...local, altText: post.title || "LinkedIn image attachment" });
        continue;
      }
      if (url.startsWith("http://") || url.startsWith("https://")) {
        const fetched = await fetchExternalImageBuffer(url);
        if (fetched) {
          images.push({ ...fetched, altText: post.title || "LinkedIn image attachment" });
        }
      }
    }
    let articlePayload;
    if (images.length === 0 && post.article_url) {
      let thumb;
      if (post.article_image_url) {
        const fetchedThumb = await fetchExternalImageBuffer(post.article_image_url);
        if (fetchedThumb) thumb = fetchedThumb;
      }
      articlePayload = {
        source: post.article_url,
        title: post.article_title || post.title || "News+ Story",
        description: post.article_summary || "",
        thumbnailImage: thumb
      };
    }
    const lockActive = await renewLease();
    if (!lockActive) {
      return {
        ok: false,
        postId,
        error: "Publishing lease expired or was reclaimed before LinkedIn request was sent."
      };
    }
    const result = await publishToLinkedInPostsApi({
      accessToken,
      personId: account.platform_account_id,
      commentary,
      images: images.length > 0 ? images : void 0,
      article: articlePayload
    });
    const finalizeOutcome = await finalizePublishedPost(db, {
      postId: post.id,
      accountId: account.id,
      accountDisplayName: account.display_name,
      commentary,
      articleUrl: post.article_url || "",
      articleTitle: post.article_title || "",
      approvedBy: post.approved_by || actor.email,
      platformPostId: result.platformPostId,
      lockToken
    }).catch(async (txErr) => {
      const txMsg = txErr instanceof Error ? txErr.message : "Database transaction rolled back";
      const rollbackMsg = `External LinkedIn post succeeded (${result.platformPostId}), but atomic database finalization rolled back (${txMsg}). Automatic retry is disabled; reconcile status before any manual action.`;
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
          details: `${finalizeOutcome.error} (LinkedIn returned ${result.platformPostId})`
        });
      }
      return { ok: false, postId: post.id, error: finalizeOutcome.error };
    }
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "post.published",
      resourceType: "post",
      resourceId: post.id,
      details: `Published to LinkedIn (${account.display_name}) -> ${result.platformPostId}`
    });
    return { ok: true, postId: post.id, platformPostId: result.platformPostId };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : "Unknown LinkedIn publishing error";
    const isUncertainOutcome = !(err instanceof LinkedInApiError) || err.isUncertain;
    const message = isUncertainOutcome ? `Uncertain LinkedIn API outcome (${rawMessage}). Automatic retry is disabled; verify on LinkedIn before retrying manually.` : rawMessage;
    await markPublishFailure(db, post, account, actor, lockToken, message, {
      markAccountExpired: err instanceof LinkedInApiError && err.isTokenExpired
    });
    return { ok: false, postId: post.id, error: message };
  } finally {
    clearInterval(heartbeatTimer);
  }
}
async function finalizePublishedPost(db, input) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return db.transaction(async (tx) => {
    const finalizeRes = await tx.run(
      `UPDATE posts
       SET status = 'published', account_id = ?, published_at = ?, platform_post_id = ?,
           error_message = '', publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [input.accountId, now, input.platformPostId, now, input.postId, input.lockToken]
    );
    if (finalizeRes.changes !== 1) {
      return {
        ok: false,
        reason: "lock_lost",
        error: "Publishing lock was lost before finalization; verify on LinkedIn whether the post was published before retrying."
      };
    }
    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, error_details,
         approved_by, published_at, created_at
       ) VALUES (?, ?, ?, 'linkedin', ?, ?, ?, ?, 'published', ?, '', ?, ?, ?)`,
      [
        crypto4.randomUUID(),
        input.postId,
        input.accountId,
        input.accountDisplayName,
        input.commentary,
        input.articleUrl,
        input.articleTitle,
        input.platformPostId,
        input.approvedBy,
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
         article_url, article_title, status, platform_post_id, error_details,
         approved_by, published_at, created_at
       ) VALUES (?, ?, ?, 'linkedin', ?, ?, ?, ?, 'failed', '', ?, ?, ?, ?)`,
      [
        crypto4.randomUUID(),
        post.id,
        account.id,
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
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "post.publish_failed",
    resourceType: "post",
    resourceId: post.id,
    details: errorMessage
  });
}

// server/settingsStore.ts
var ENCRYPTED_DB_SECRET_KEYS = /* @__PURE__ */ new Set([
  "LINKEDIN_CLIENT_SECRET",
  "GEMINI_API_KEY",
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
    key: "GEMINI_API_KEY",
    label: "Gemini API Key (GEMINI_API_KEY)",
    description: "Server-side Google Gemini API key powering AI Content Studio drafting, rewriting, and hashtag generation.",
    group: "services",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    placeholders: ["MY_GEMINI_API_KEY"]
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
async function runWorkerTick() {
  if (globalWorker.__workerRunning) {
    return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0 };
  }
  globalWorker.__workerRunning = true;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let recoveredLocks = 0;
  try {
    const db = await getDb();
    if (!isRuntimeCacheHydrated()) {
      await hydrateRuntimeConfigCache();
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await db.run("DELETE FROM sessions WHERE expires_at <= ?", [nowIso]);
    await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
    const legacyCutoff = new Date(Date.now() - 5 * 60 * 1e3).toISOString();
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
      const recoveryMsg = "Publication lease expired after worker interruption. Verify on LinkedIn before retrying to avoid duplicate posts.";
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
    const duePosts = await db.query(
      `SELECT id FROM posts
       WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ? AND publish_lock_token = ''
       ORDER BY scheduled_at ASC
       LIMIT 10`,
      [nowIso]
    );
    for (const row of duePosts) {
      processed += 1;
      const result = await executePublishPost(row.id, {
        id: "system-worker",
        email: "scheduler@newsplus.ink"
      });
      if (result.ok) succeeded += 1;
      else failed += 1;
    }
    const nowMs = Date.now();
    const lastSync = globalWorker.__lastNewsSyncAt ?? 0;
    if (nowMs - lastSync >= 30 * 60 * 1e3) {
      globalWorker.__lastNewsSyncAt = nowMs;
      const settings = await loadAppSettings();
      if (settings.auto_fetch_newsplus) {
        try {
          await syncNewsPlusArticles(20);
          if (settings.auto_draft_top_articles) {
            const fresh = await db.query(
              `SELECT id FROM news_articles WHERE status = 'new' ORDER BY published_at DESC LIMIT 2`
            );
            for (const art of fresh) {
              await createDraftFromNewsArticle({
                articleId: art.id,
                actorId: "system-worker",
                actorEmail: "automation@newsplus.ink",
                useAi: Boolean(getEffectiveGeminiApiKey())
              });
            }
          }
        } catch (err) {
          console.warn("Background News+ sync skipped:", err instanceof Error ? err.message : err);
        }
      }
    }
  } finally {
    globalWorker.__workerRunning = false;
  }
  return { processed, succeeded, failed, recoveredLocks };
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
  runWorkerTick,
  startBackgroundWorker
};
