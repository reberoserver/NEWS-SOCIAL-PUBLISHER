// server.ts
import "dotenv/config";
import crypto7 from "node:crypto";
import fs5 from "node:fs";
import path6 from "node:path";
import cookieParser from "cookie-parser";
import express from "express";

// server/ai.ts
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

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
function isStrongEncryptionKeyFormat(raw) {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return true;
  if (Buffer.from(trimmed, "base64").length === 32 && trimmed.length >= 43) return true;
  return trimmed.length >= 32;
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
function writeBootstrapConfig(data) {
  const cfgPath = getBootstrapConfigPath();
  const dir = path.dirname(cfgPath);
  ensurePrivateDir(dir);
  const tmpPath = `${cfgPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}
`, { mode: 384 });
  fs.renameSync(tmpPath, cfgPath);
  try {
    fs.chmodSync(cfgPath, 384);
  } catch {
  }
}
function maskSecretValue(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 4) return "\u2022\u2022\u2022\u2022";
  return `\u2022\u2022\u2022\u2022${trimmed.slice(-4)}`;
}
function computeKeyFingerprint(keyBuf) {
  return crypto.createHash("sha256").update(keyBuf).digest("hex").slice(0, 12);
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
function getEffectiveAdminEmail() {
  return resolveSettingValue("ADMIN_EMAIL", [], "reberoedu@gmail.com").value.toLowerCase();
}
function getEffectiveAdminPasscodeStatus() {
  const override = getRuntimeOverride("ADMIN_PASSCODE");
  if (override && override.value) {
    return {
      source: "admin",
      hash: override.value,
      updatedAt: override.updatedAt,
      updatedBy: override.updatedBy
    };
  }
  const envPlain = process.env["ADMIN_PASSCODE"]?.trim();
  if (envPlain) {
    return { source: "env", envPlain, updatedAt: null, updatedBy: "" };
  }
  return { source: "unset", updatedAt: null, updatedBy: "" };
}
function wrapTokenEncryptionKeyWithKek(plainKeyRaw, actorEmail) {
  const kek = getKeyEncryptionKey();
  const keyBuf = derive32ByteKey(plainKeyRaw);
  const existing = readBootstrapConfig();
  const updated = {
    ...existing,
    wrappedTokenEncryptionKey: encryptWithKey(plainKeyRaw, kek, "kek1"),
    tokenKeyId: computeKeyFingerprint(keyBuf),
    tokenKeyMask: maskSecretValue(plainKeyRaw),
    tokenKeyUpdatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    tokenKeyUpdatedBy: actorEmail
  };
  writeBootstrapConfig(updated);
  return updated;
}
function stageSqlitePathInBootstrap(targetPath, actorEmail) {
  const existing = readBootstrapConfig();
  const updated = {
    ...existing,
    sqlitePath: targetPath,
    sqlitePathUpdatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    sqlitePathUpdatedBy: actorEmail
  };
  writeBootstrapConfig(updated);
  return updated;
}
function clearStagedSqlitePathInBootstrap() {
  const existing = readBootstrapConfig();
  const updated = { ...existing };
  delete updated.sqlitePath;
  delete updated.sqlitePathUpdatedAt;
  delete updated.sqlitePathUpdatedBy;
  writeBootstrapConfig(updated);
  return updated;
}

// server/ai.ts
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
async function pingGeminiConnection(overrideApiKey) {
  const ai = getAiClient(overrideApiKey);
  const start = Date.now();
  const timeoutMs = 12e3;
  let timer;
  const response = await Promise.race([
    ai.models.generateContent({
      model: GEMINI_MODEL_NAME,
      contents: "Reply with OK",
      config: {
        systemInstruction: "Reply with exactly OK.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
      }
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Gemini API request timed out after ${timeoutMs / 1e3}s.`));
      }, timeoutMs);
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
  const latencyMs = Date.now() - start;
  const reply = (response.text ?? "").trim();
  if (!reply) {
    throw new Error("Gemini API responded without text content.");
  }
  return {
    model: GEMINI_MODEL_NAME,
    reply,
    latencyMs
  };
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
async function generateTopicLinkedInPost(input) {
  const ai = getAiClient();
  const prompt = [
    `Create a LinkedIn post on the following topic:`,
    `Topic / Brief: ${input.topic}`,
    `Tone: ${input.tone || "Executive & analytical"}`,
    `Target Audience: ${input.audience || "Media leaders, founders, and East African professionals"}`,
    input.includeUrl ? `Include this link naturally: ${input.includeUrl}` : ""
  ].filter(Boolean).join("\n");
  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction: "You are a senior LinkedIn editorial writer for Rebero Incorporated Tech Ltd. Produce clear, scannable, human-sounding posts under 1,800 characters.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          content: { type: Type.STRING },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING }
          }
        },
        required: ["content", "hashtags"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  if (!parsed.content) {
    throw new Error("Gemini returned an empty post.");
  }
  return {
    content: parsed.content.trim(),
    hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags : []
  };
}
async function transformPostContent(input) {
  const ai = getAiClient();
  const instructionMap = {
    rewrite: `Rewrite this LinkedIn post with fresh phrasing and sharper structure while preserving all facts and URLs. Tone: ${input.tone || "editorial"}.`,
    shorten: "Condense this LinkedIn post to under 650 characters while keeping the core insight and any URLs intact.",
    improve: "Improve clarity, opening hook strength, paragraph rhythm, and executive polish without inventing facts.",
    hashtags: "Keep the post text unchanged and generate 4 to 6 high-signal, relevant LinkedIn hashtags."
  };
  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: `${instructionMap[input.mode]}

Original Post:
${input.content}`,
    config: {
      systemInstruction: "You are a precise LinkedIn copy editor. Preserve all URLs and factual claims. Return valid JSON only.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          content: { type: Type.STRING },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING }
          }
        },
        required: ["content", "hashtags"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  return {
    content: (parsed.content || input.content).trim(),
    hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags : []
  };
}

// server/config.ts
import path3 from "node:path";

// server/oauthHelpers.ts
import crypto3 from "node:crypto";

// server/db.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { Pool } from "pg";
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

// server/security.ts
import crypto2 from "node:crypto";
var globalSec = globalThis;
function getSessionSecret() {
  return getEffectiveSessionSecret();
}
function encryptSecret(plaintext) {
  return encryptWithKey(plaintext, getEffectiveEncryptionKeyBuffer(), "v1");
}
function decryptSecret(ciphertext) {
  return decryptWithKey(ciphertext, getEffectiveEncryptionKeyBuffer(), "v1");
}
async function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = await new Promise((resolve, reject) => {
    crypto2.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt:${salt}:${derived.toString("hex")}`;
}
async function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexHash] = parts;
  const derived = await new Promise((resolve, reject) => {
    crypto2.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  const expected = Buffer.from(hexHash, "hex");
  if (expected.length !== derived.length) return false;
  return crypto2.timingSafeEqual(expected, derived);
}
function hashToken(token) {
  return crypto2.createHmac("sha256", getSessionSecret()).update(token, "utf8").digest("hex");
}
function getAppUrl() {
  return getEffectiveAppUrl();
}
function getExpectedOrigin() {
  return new URL(getAppUrl()).origin;
}
function isAllowedRequestOrigin(req) {
  const originHeader = req.headers.origin;
  if (!originHeader) {
    const secFetchSite = req.headers["sec-fetch-site"];
    return secFetchSite === "same-origin";
  }
  if (originHeader === getExpectedOrigin()) return true;
  try {
    const parsed = new URL(originHeader);
    const reqHost = req.headers["x-forwarded-host"]?.split(",")[0]?.trim() || req.headers.host;
    if (reqHost && parsed.host === reqHost) {
      return true;
    }
    if ((parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") && process.env["NODE_ENV"] !== "production") {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
function checkRateLimit(bucketKey, maxRequests, windowMs) {
  const buckets = globalSec.__rateBuckets ??= /* @__PURE__ */ new Map();
  const now = Date.now();
  if (buckets.size > 5e3) {
    for (const [k, v] of buckets.entries()) {
      if (v.resetAt <= now) buckets.delete(k);
    }
  }
  const current = buckets.get(bucketKey);
  if (!current || current.resetAt <= now) {
    buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (current.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1e3))
    };
  }
  current.count += 1;
  return { allowed: true, retryAfterSec: 0 };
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
function sanitizeSafeHttpUrl(rawUrl) {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL must be a valid http:// or https:// address.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http:// and https:// URLs are permitted.");
  }
  return parsed.toString();
}
function timingSafeEqualStrings(a, b) {
  const digestA = crypto2.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto2.createHash("sha256").update(b, "utf8").digest();
  return crypto2.timingSafeEqual(digestA, digestB);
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
var OAUTH_STATE_COOKIE_NAME = "linkedin_oauth_nonce";
var SESSION_COOKIE_NAME = "np_publisher_session";
function getLinkedInRedirectUri() {
  return `${getAppUrl()}/auth/callback`;
}
function sha256Hex(value) {
  return crypto3.createHash("sha256").update(value, "utf8").digest("hex");
}
async function createOAuthState(userId) {
  const db = await getDb();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
  const state = crypto3.randomBytes(32).toString("hex");
  const nonce = crypto3.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + STATE_TTL_MS).toISOString();
  await db.run(
    `INSERT INTO oauth_states (state_hash, nonce_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [sha256Hex(state), sha256Hex(nonce), userId, expiresAt, nowIso]
  );
  return { state, nonce };
}
async function consumeOAuthState(incomingState, cookieNonce) {
  if (!incomingState || !cookieNonce) return { valid: false };
  const db = await getDb();
  const stateHash = sha256Hex(incomingState);
  const nonceHash = sha256Hex(cookieNonce);
  const entry = await db.get("SELECT user_id, nonce_hash, expires_at FROM oauth_states WHERE state_hash = ?", [stateHash]);
  if (!entry) return { valid: false };
  const expiresMs = new Date(entry.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return { valid: false };
  }
  const expectedBuf = Buffer.from(entry.nonce_hash, "utf8");
  const actualBuf = Buffer.from(nonceHash, "utf8");
  const matched = expectedBuf.length === actualBuf.length && crypto3.timingSafeEqual(expectedBuf, actualBuf);
  if (!matched) return { valid: false };
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const delRes = await db.run(
    "DELETE FROM oauth_states WHERE state_hash = ? AND nonce_hash = ? AND expires_at > ?",
    [stateHash, nonceHash, nowIso]
  );
  if (delRes.changes !== 1) return { valid: false };
  return { valid: true, userId: entry.user_id };
}
function renderOAuthCallbackHtml(success, errorMessage) {
  const payload = success ? { type: "OAUTH_AUTH_SUCCESS" } : { type: "OAUTH_AUTH_ERROR", error: errorMessage || "LinkedIn authentication failed" };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success ? "LinkedIn account connected. This window will close automatically." : `LinkedIn connection failed: ${errorMessage || "Please close this window and try again."}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>LinkedIn OAuth Callback \u2014 News+ Social Publisher</title>
    <style>
      body { background:#090d16; color:#f1f5f9; font-family:system-ui,sans-serif; padding:32px; text-align:center; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText.replace(/</g, "&lt;")}</p>
  </body>
</html>`;
}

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

// server/config.ts
function isValidHttpUrl(raw) {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
function getEnvironmentStatus() {
  const isProd = process.env["NODE_ENV"] === "production";
  const warnings = [];
  const geminiResolved = resolveSettingValue("GEMINI_API_KEY", ["MY_GEMINI_API_KEY"]);
  const geminiKey = getEffectiveGeminiApiKey();
  const geminiConfigured = Boolean(geminiKey);
  const appUrlResolved = resolveSettingValue("APP_URL", ["MY_APP_URL"]);
  const appUrlConfigured = Boolean(appUrlResolved.value);
  const appUrlValid = !appUrlConfigured || isValidHttpUrl(appUrlResolved.value);
  const effectiveAppUrl = getEffectiveAppUrl();
  if (isProd && (!appUrlConfigured || !appUrlValid || !effectiveAppUrl.startsWith("https://"))) {
    warnings.push(
      "APP_URL should be set to your final https:// domain (e.g. https://publisher.newsplus.ink)."
    );
  }
  const { clientId: liClientId, clientSecret: liClientSecret } = getEffectiveLinkedInCredentials();
  const liIdResolved = resolveSettingValue("LINKEDIN_CLIENT_ID");
  const liSecretResolved = resolveSettingValue("LINKEDIN_CLIENT_SECRET");
  const linkedinConfigured = Boolean(liClientId && liClientSecret);
  if (!linkedinConfigured) {
    warnings.push(
      "LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are required to connect LinkedIn OAuth."
    );
  }
  const liVerResolved = resolveSettingValue("LINKEDIN_API_VERSION", [], "202611");
  const liVersionCheck = validateLinkedInApiVersion(liVerResolved.value);
  const liVersion = liVersionCheck.version;
  const liVersionValid = liVersionCheck.valid;
  if (!liVersionValid) {
    warnings.push(`LINKEDIN_API_VERSION issue: ${liVersionCheck.note}`);
  } else if (!liVersionCheck.documented) {
    warnings.push(
      `LINKEDIN_API_VERSION ${liVersion} is not in the verified documented list (202512\u2013202611); verify in LinkedIn Developer docs.`
    );
  }
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  const sqliteMeta = getConfiguredSqlitePath();
  const configuredSqlitePath = path3.resolve(process.cwd(), sqliteMeta.value);
  const activeSqlitePath = getActiveSqlitePath() || configuredSqlitePath;
  const databaseDialect = dbUrl ? "postgres" : "sqlite";
  const dbUrlValid = dbUrl ? /^postgres(ql)?:\/\/.+/i.test(dbUrl) : true;
  const sqliteRestartRequired = databaseDialect === "sqlite" && Boolean(getActiveSqlitePath()) && path3.resolve(activeSqlitePath) !== path3.resolve(configuredSqlitePath);
  if (dbUrl && !dbUrlValid) {
    warnings.push("DATABASE_URL must be a valid postgres:// or postgresql:// connection URI.");
  }
  if (sqliteRestartRequired) {
    warnings.push(
      `SQLITE_PATH staged (${sqliteMeta.value}). Application restart is required before opening the new database file.`
    );
  }
  const sessionResolved = resolveSettingValue("SESSION_SECRET");
  const sessionSecret = sessionResolved.value;
  const sessionSecretValid = Boolean(sessionSecret && sessionSecret.length >= 32);
  if (isProd && !sessionSecretValid) {
    warnings.push(
      "SESSION_SECRET should be a 32+ character random secret in production so sessions survive restarts."
    );
  }
  const encKeyResolved = resolveSettingValue("TOKEN_ENCRYPTION_KEY");
  const encKey = encKeyResolved.value;
  const encKeyValid = Boolean(encKey && isStrongEncryptionKeyFormat(encKey));
  if (isProd && !encKeyValid) {
    warnings.push(
      "TOKEN_ENCRYPTION_KEY should be a fixed 32-byte hex (64 chars) or base64 key in production so OAuth tokens remain decryptable across restarts and cron jobs."
    );
  }
  const newsplusResolved = resolveSettingValue("NEWSPLUS_API_BASE", [], "https://newsplus.ink");
  const newsplusBase = getEffectiveNewsPlusBaseUrl();
  const newsplusValid = isValidHttpUrl(newsplusBase);
  if (!newsplusValid) {
    warnings.push("NEWSPLUS_API_BASE must be a valid HTTP/HTTPS URL.");
  }
  const adminEmailResolved = resolveSettingValue("ADMIN_EMAIL", [], "reberoedu@gmail.com");
  const adminEmail = getEffectiveAdminEmail();
  const passcodeStatus = getEffectiveAdminPasscodeStatus();
  const checks = [
    {
      key: "APP_URL",
      requiredFor: "OAuth callbacks & origin verification",
      configured: appUrlConfigured,
      valid: appUrlValid,
      source: appUrlResolved.source,
      note: appUrlConfigured ? appUrlValid ? `${effectiveAppUrl} (${appUrlResolved.source})` : "Invalid URL format" : `Runtime fallback (${effectiveAppUrl})`
    },
    {
      key: "LINKEDIN_CLIENT_ID",
      requiredFor: "LinkedIn OAuth 2.0 client",
      configured: Boolean(liClientId),
      valid: Boolean(liClientId),
      source: liIdResolved.source,
      note: liClientId ? `Configured (${liIdResolved.source})` : "Pending LinkedIn Developer App ID"
    },
    {
      key: "LINKEDIN_CLIENT_SECRET",
      requiredFor: "LinkedIn OAuth token exchange",
      configured: Boolean(liClientSecret),
      valid: Boolean(liClientSecret),
      source: liSecretResolved.source,
      note: liClientSecret ? `Configured & encrypted (${liSecretResolved.source})` : "Pending LinkedIn Developer App Secret"
    },
    {
      key: "LINKEDIN_API_VERSION",
      requiredFor: "Versioned /rest/posts header",
      configured: true,
      valid: liVersionValid,
      source: liVerResolved.source,
      note: liVersionCheck.note
    },
    {
      key: databaseDialect === "postgres" ? "DATABASE_URL" : "SQLITE_PATH",
      requiredFor: "Primary persistent datastore",
      configured: true,
      valid: dbUrlValid,
      source: databaseDialect === "postgres" ? "env" : sqliteMeta.source,
      pendingRestart: sqliteRestartRequired,
      note: databaseDialect === "postgres" ? "PostgreSQL configured" : sqliteRestartRequired ? `Restart required: staged ${sqliteMeta.value} (active: ${activeSqlitePath})` : `SQLite (${sqliteMeta.value})`
    },
    {
      key: "SESSION_SECRET",
      requiredFor: "Cookie & token HMAC signing",
      configured: Boolean(sessionSecret),
      valid: !isProd || sessionSecretValid,
      source: sessionResolved.source,
      note: sessionSecret ? sessionSecretValid ? `Configured 32+ chars (${sessionResolved.source})` : `Configured (short \u2014 recommend 32+ chars, ${sessionResolved.source})` : isProd ? "Missing in production (ephemeral fallback)" : "Dev ephemeral fallback active"
    },
    {
      key: "TOKEN_ENCRYPTION_KEY",
      requiredFor: "AES-256-GCM OAuth token encryption",
      configured: Boolean(encKey),
      valid: !isProd || encKeyValid,
      source: encKeyResolved.source,
      note: encKey ? encKeyValid ? `Configured 32-byte DEK (${encKeyResolved.source}, KEK-wrapped)` : `Configured (derived key \u2014 recommend 64-char hex, ${encKeyResolved.source})` : isProd ? "Missing in production" : "Dev ephemeral fallback active"
    },
    {
      key: "GEMINI_API_KEY",
      requiredFor: "AI Content Studio & article drafting",
      configured: geminiConfigured,
      valid: true,
      source: geminiResolved.source,
      note: geminiConfigured ? `Configured (${geminiResolved.source})` : "Unconfigured (manual studio remains available)"
    },
    {
      key: "NEWSPLUS_API_BASE",
      requiredFor: "News+ article feed sync",
      configured: true,
      valid: newsplusValid,
      source: newsplusResolved.source,
      note: `${newsplusBase} (${newsplusResolved.source})`
    },
    {
      key: "ADMIN_EMAIL / ADMIN_PASSCODE",
      requiredFor: "Administrator identity & passcode",
      configured: Boolean(adminEmail),
      valid: true,
      source: passcodeStatus.source !== "unset" ? passcodeStatus.source : adminEmailResolved.source,
      note: passcodeStatus.source !== "unset" ? `${adminEmail} (${passcodeStatus.source} hashed passcode)` : `${adminEmail} (DB claim password)`
    }
  ];
  const readyForProduction = linkedinConfigured && dbUrlValid && liVersionValid && newsplusValid && !sqliteRestartRequired && (!isProd || sessionSecretValid && encKeyValid && appUrlConfigured && appUrlValid);
  return {
    readyForProduction,
    nodeVersion: process.version,
    databaseDialect,
    activeSqlitePath,
    configuredSqlitePath,
    sqliteRestartRequired,
    linkedinConfigured,
    geminiConfigured,
    appUrl: effectiveAppUrl,
    linkedinApiVersion: liVersion,
    newsplusApiBase: newsplusBase,
    warnings,
    checks
  };
}
function logStartupConfigWarnings() {
  const report = getEnvironmentStatus();
  if (report.warnings.length > 0) {
    console.warn("[News+ Social Publisher] Configuration advisories:");
    for (const w of report.warnings) {
      console.warn(`  - ${w}`);
    }
  }
  return report;
}

// server/newsplus.ts
import crypto4 from "node:crypto";

// server/rules.ts
var ROLE_PERMISSIONS = {
  viewer: /* @__PURE__ */ new Set(["view_workspace"]),
  editor: /* @__PURE__ */ new Set([
    "view_workspace",
    "create_post",
    "edit_post",
    "use_ai",
    "sync_articles",
    "schedule_post"
  ]),
  admin: /* @__PURE__ */ new Set([
    "view_workspace",
    "create_post",
    "edit_post",
    "delete_post",
    "use_ai",
    "sync_articles",
    "approve_post",
    "schedule_post",
    "publish_post",
    "manage_accounts",
    "manage_settings",
    "manage_users",
    "view_audit_logs"
  ])
};
function canUserPerform(role, action) {
  return ROLE_PERMISSIONS[role]?.has(action) ?? false;
}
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
function resolvePostStatusAfterEdit(currentStatus, contentChanged) {
  if (currentStatus === "published" || currentStatus === "publishing") {
    return { status: currentStatus, clearApproval: false };
  }
  if (contentChanged && (currentStatus === "approved" || currentStatus === "scheduled")) {
    return { status: "pending_approval", clearApproval: true };
  }
  return { status: currentStatus, clearApproval: false };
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
          crypto4.randomUUID(),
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
  const postId = crypto4.randomUUID();
  const idempotencyKey = `article-${article.external_id}-${crypto4.randomBytes(6).toString("hex")}`;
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
import crypto5 from "node:crypto";
import fs3 from "node:fs";
import os from "node:os";
import path4 from "node:path";
var UPLOADS_DIR = path4.resolve(process.cwd(), "data", "uploads");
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
  const resolved = path4.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path4.sep) || !fs3.existsSync(resolved)) {
    return null;
  }
  const buffer = fs3.readFileSync(resolved);
  const ext = path4.extname(filename).toLowerCase();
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
  const lockToken = crypto5.randomUUID();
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
        crypto5.randomUUID(),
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
        crypto5.randomUUID(),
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
import crypto6 from "node:crypto";
import fs4 from "node:fs";
import path5 from "node:path";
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
function inspectSqliteTargetPath(candidatePath) {
  const inputPath = candidatePath.trim();
  const activePath = getActiveSqlitePath() || path5.resolve(process.cwd(), getConfiguredSqlitePath().value);
  if (!inputPath || inputPath.includes("\0")) {
    return {
      inputPath,
      resolvedPath: "",
      activePath,
      sameAsActive: false,
      valid: false,
      error: "SQLite path cannot be empty or contain null bytes.",
      fileExists: false,
      isDirectory: false,
      sizeBytes: 0,
      parentDir: "",
      parentDirExists: false,
      writable: false,
      warning: "Provide a valid file path ending in .db or .sqlite."
    };
  }
  const resolvedPath = path5.resolve(process.cwd(), inputPath);
  const parentDir = path5.dirname(resolvedPath);
  const sameAsActive = path5.resolve(activePath) === resolvedPath;
  const fileExists = fs4.existsSync(resolvedPath);
  let isDirectory = false;
  let sizeBytes = 0;
  if (fileExists) {
    const stat = fs4.statSync(resolvedPath);
    isDirectory = stat.isDirectory();
    sizeBytes = isDirectory ? 0 : stat.size;
  }
  if (isDirectory) {
    return {
      inputPath,
      resolvedPath,
      activePath,
      sameAsActive,
      valid: false,
      error: "Target SQLITE_PATH points to a directory rather than a database file.",
      fileExists: true,
      isDirectory: true,
      sizeBytes: 0,
      parentDir,
      parentDirExists: fs4.existsSync(parentDir),
      writable: false,
      warning: "Choose a file path such as ./data/newsplus_publisher.db."
    };
  }
  const ext = path5.extname(resolvedPath).toLowerCase();
  if (![".db", ".sqlite", ".sqlite3"].includes(ext)) {
    return {
      inputPath,
      resolvedPath,
      activePath,
      sameAsActive,
      valid: false,
      error: "SQLite database filenames should end with .db, .sqlite, or .sqlite3.",
      fileExists,
      isDirectory: false,
      sizeBytes,
      parentDir,
      parentDirExists: fs4.existsSync(parentDir),
      writable: false,
      warning: "Use a standard SQLite extension (.db, .sqlite, or .sqlite3)."
    };
  }
  const parentDirExists = fs4.existsSync(parentDir);
  let checkTarget = fileExists ? resolvedPath : parentDir;
  while (!fs4.existsSync(checkTarget)) {
    const next = path5.dirname(checkTarget);
    if (next === checkTarget) break;
    checkTarget = next;
  }
  let writable = false;
  try {
    fs4.accessSync(checkTarget, fs4.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  let warning = "";
  if (!writable) {
    warning = `Target path or parent directory (${checkTarget}) is not writable by this process.`;
  } else if (sameAsActive) {
    warning = "Matches the currently active SQLite database file.";
  } else if (fileExists) {
    warning = `Existing database file found (${sizeBytes.toLocaleString()} bytes). Switching requires an application restart and will load that file instead of the current database.`;
  } else {
    warning = "No database file exists at this path yet. Saving will NOT switch immediately; after restarting, a brand-new empty database will be initialized unless you copy your current .db file there first.";
  }
  return {
    inputPath,
    resolvedPath,
    activePath,
    sameAsActive,
    valid: writable,
    error: writable ? void 0 : warning,
    fileExists,
    isDirectory,
    sizeBytes,
    parentDir,
    parentDirExists,
    writable,
    warning
  };
}
function statusToLabel(status) {
  switch (status) {
    case "ready":
      return "Ready";
    case "missing":
      return "Missing configuration";
    case "invalid":
      return "Invalid configuration";
    case "connected":
      return "Connected";
    case "connection_failed":
      return "Connection failed";
    case "restart_required":
      return "Restart required";
  }
}
async function getAdminSettingsSummaries() {
  const db = await getDb();
  const dbRows = await db.query(
    "SELECT key, updated_at, updated_by FROM system_settings"
  );
  const dbMetaMap = new Map(dbRows.map((r) => [r.key, r]));
  const bootstrap = readBootstrapConfig();
  const envReport = getEnvironmentStatus();
  return ADMIN_SETTINGS_CATALOG.map((meta) => {
    const dbMeta = dbMetaMap.get(meta.key);
    if (meta.key === "ADMIN_PASSCODE") {
      const pStatus = getEffectiveAdminPasscodeStatus();
      const configured2 = pStatus.source !== "unset";
      const status2 = configured2 ? "ready" : "missing";
      return {
        key: meta.key,
        label: meta.label,
        description: meta.description,
        group: meta.group,
        isSecret: true,
        canGenerate: false,
        canReset: pStatus.source === "admin",
        requiresRestartOnChange: false,
        requiresConfirmation: false,
        pendingRestart: false,
        source: pStatus.source,
        configured: configured2,
        valid: true,
        status: status2,
        statusLabel: configured2 ? "Ready" : "DB claim password active",
        value: "",
        maskedValue: configured2 ? "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (scrypt/protected)" : "Not configured",
        validationMessage: pStatus.source === "admin" ? "Salted scrypt passcode hash stored in Admin Settings." : pStatus.source === "env" ? "Environment ADMIN_PASSCODE active." : "Uses workspace user account password.",
        updatedAt: pStatus.updatedAt ?? dbMeta?.updated_at ?? null,
        updatedBy: pStatus.updatedBy || dbMeta?.updated_by || ""
      };
    }
    if (meta.key === "TOKEN_ENCRYPTION_KEY") {
      const resolved2 = resolveSettingValue("TOKEN_ENCRYPTION_KEY");
      const configured2 = Boolean(resolved2.value);
      const valid2 = configured2 ? isStrongEncryptionKeyFormat(resolved2.value) : false;
      let status2 = "missing";
      let validationMessage2 = "Using ephemeral dev fallback. Generate or set a persistent 32-byte key.";
      if (configured2 && valid2) {
        status2 = "ready";
        const keyId = bootstrap.tokenKeyId || computeKeyFingerprint(derive32ByteKey(resolved2.value));
        validationMessage2 = `Active 32-byte AES-256-GCM DEK (Key ID: ${keyId}${resolved2.source === "admin" ? ", wrapped by persistent KEK" : ""}).`;
      } else if (configured2 && !valid2) {
        status2 = "invalid";
        validationMessage2 = "Key is short \u2014 recommend 64 hex chars or 32-byte base64.";
      }
      return {
        key: meta.key,
        label: meta.label,
        description: meta.description,
        group: meta.group,
        isSecret: true,
        canGenerate: true,
        canReset: false,
        requiresRestartOnChange: false,
        requiresConfirmation: true,
        pendingRestart: false,
        source: resolved2.source,
        configured: configured2,
        valid: valid2 || !configured2,
        status: status2,
        statusLabel: statusToLabel(status2),
        value: "",
        maskedValue: configured2 ? bootstrap.tokenKeyMask || maskSecretValue(resolved2.value) : "Not configured",
        validationMessage: validationMessage2,
        updatedAt: resolved2.updatedAt ?? dbMeta?.updated_at ?? null,
        updatedBy: resolved2.updatedBy || dbMeta?.updated_by || ""
      };
    }
    const resolved = resolveSettingValue(meta.key, meta.placeholders || [], meta.defaultValue || "");
    let configured = Boolean(resolved.value);
    let valid = true;
    let status = configured ? "ready" : "missing";
    let validationMessage = "";
    let pendingRestart = false;
    if (meta.key === "APP_URL") {
      const effective = getEffectiveAppUrl();
      if (resolved.value) {
        try {
          const parsed = new URL(resolved.value);
          valid = parsed.protocol === "https:" || parsed.protocol === "http:";
          validationMessage = valid ? `OAuth callback: ${effective}/auth/callback` : "Invalid URL format.";
        } catch {
          valid = false;
          validationMessage = "Must be a valid http:// or https:// URL.";
        }
      } else {
        configured = false;
        valid = true;
        validationMessage = `Using runtime fallback (${effective}). Set explicit https:// URL for production.`;
      }
      status = !configured ? "missing" : valid ? "ready" : "invalid";
    } else if (meta.key === "SQLITE_PATH") {
      const inspection = inspectSqliteTargetPath(resolved.value);
      valid = inspection.valid;
      pendingRestart = envReport.sqliteRestartRequired;
      status = pendingRestart ? "restart_required" : valid ? "ready" : "invalid";
      validationMessage = pendingRestart ? `Staged ${resolved.value} \u2014 application restart required (active: ${inspection.activePath}).` : inspection.warning;
    } else if (meta.key === "LINKEDIN_API_VERSION") {
      const check = validateLinkedInApiVersion(resolved.value);
      valid = check.valid;
      status = valid ? "ready" : "invalid";
      validationMessage = check.note;
    } else if (meta.key === "SESSION_SECRET") {
      valid = configured ? resolved.value.length >= 32 : true;
      status = !configured ? "missing" : valid ? "ready" : "invalid";
      validationMessage = !configured ? "Using ephemeral session secret; generate a 32+ character secret for persistence." : valid ? "32+ character HMAC session secret active." : "Secret is shorter than 32 characters.";
    } else if (meta.key === "NEWSPLUS_API_BASE") {
      try {
        validateExternalHttpUrl(resolved.value);
        valid = true;
        validationMessage = `Endpoint: ${resolved.value}/api/articles`;
      } catch (err) {
        valid = false;
        validationMessage = err instanceof Error ? err.message : "Invalid News+ URL";
      }
      status = valid ? "ready" : "invalid";
    } else if (meta.key === "ADMIN_EMAIL") {
      valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolved.value);
      status = valid ? "ready" : "invalid";
      validationMessage = valid ? `Primary admin: ${resolved.value}` : "Invalid email address.";
    } else if (meta.key === "GEMINI_API_KEY") {
      status = configured ? "ready" : "missing";
      validationMessage = configured ? `Server key configured (${resolved.source}). Run Test Connection to verify Gemini API reachability.` : "Not configured \u2014 manual post editing remains active.";
    } else {
      status = configured ? "ready" : "missing";
      validationMessage = configured ? `Configured (${resolved.source}).` : "Pending configuration.";
    }
    return {
      key: meta.key,
      label: meta.label,
      description: meta.description,
      group: meta.group,
      isSecret: meta.isSecret,
      canGenerate: meta.canGenerate,
      canReset: meta.canReset && resolved.source === "admin",
      requiresRestartOnChange: meta.requiresRestartOnChange,
      requiresConfirmation: meta.requiresConfirmation,
      pendingRestart,
      source: resolved.source,
      configured,
      valid,
      status,
      statusLabel: statusToLabel(status),
      value: meta.isSecret ? "" : resolved.value,
      maskedValue: meta.isSecret ? configured ? maskSecretValue(resolved.value) : "Not configured" : "",
      validationMessage,
      updatedAt: resolved.updatedAt ?? dbMeta?.updated_at ?? null,
      updatedBy: resolved.updatedBy || dbMeta?.updated_by || ""
    };
  });
}
async function upsertDbSetting(key, value, isSecret, actorEmail) {
  const db = await getDb();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = await db.get("SELECT key FROM system_settings WHERE key = ?", [key]);
  if (existing) {
    await db.run(
      `UPDATE system_settings SET value = ?, is_secret = ?, source = 'admin', updated_by = ?, updated_at = ? WHERE key = ?`,
      [value, isSecret ? 1 : 0, actorEmail, now, key]
    );
  } else {
    await db.run(
      `INSERT INTO system_settings (key, value, is_secret, source, updated_by, updated_at)
       VALUES (?, ?, ?, 'admin', ?, ?)`,
      [key, value, isSecret ? 1 : 0, actorEmail, now]
    );
  }
  return now;
}
async function rotateTokenEncryptionKey(candidateKeyRaw, generate, actor, ipAddress = "") {
  const nextRaw = generate ? crypto6.randomBytes(32).toString("hex") : (candidateKeyRaw || "").trim();
  if (!nextRaw || !isStrongEncryptionKeyFormat(nextRaw)) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must be a 64-character hex string, 32-byte base64 key, or 32+ character secret."
    );
  }
  const oldKeyBuf = getEffectiveEncryptionKeyBuffer();
  const newKeyBuf = derive32ByteKey(nextRaw);
  const db = await getDb();
  const accounts = await db.query("SELECT id, display_name, encrypted_access_token, encrypted_refresh_token FROM social_accounts");
  const reEncryptedAccountRows = [];
  for (const acc of accounts) {
    let nextAccess = "";
    let nextRefresh = "";
    if (acc.encrypted_access_token) {
      try {
        const plainAccess = decryptWithKey(acc.encrypted_access_token, oldKeyBuf, "v1");
        nextAccess = encryptWithKey(plainAccess, newKeyBuf, "v1");
      } catch {
        throw new Error(
          `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt access token for account "${acc.display_name || acc.id}".`
        );
      }
    }
    if (acc.encrypted_refresh_token) {
      try {
        const plainRefresh = decryptWithKey(acc.encrypted_refresh_token, oldKeyBuf, "v1");
        nextRefresh = encryptWithKey(plainRefresh, newKeyBuf, "v1");
      } catch {
        throw new Error(
          `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt refresh token for account "${acc.display_name || acc.id}".`
        );
      }
    }
    reEncryptedAccountRows.push({ id: acc.id, access: nextAccess, refresh: nextRefresh });
  }
  const secretRows = await db.query(
    `SELECT key, value FROM system_settings WHERE is_secret = 1 AND key IN ('LINKEDIN_CLIENT_SECRET', 'GEMINI_API_KEY', 'SESSION_SECRET')`
  );
  const reEncryptedSettingRows = [];
  for (const row of secretRows) {
    if (!row.value) continue;
    try {
      const plain = decryptWithKey(row.value, oldKeyBuf, "v1");
      reEncryptedSettingRows.push({
        key: row.key,
        value: encryptWithKey(plain, newKeyBuf, "v1")
      });
    } catch {
      throw new Error(
        `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt existing stored secret "${row.key}".`
      );
    }
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const keyId = computeKeyFingerprint(newKeyBuf);
  const maskedValue = maskSecretValue(nextRaw);
  await db.transaction(async (tx) => {
    for (const acc of reEncryptedAccountRows) {
      await tx.run(
        `UPDATE social_accounts SET encrypted_access_token = ?, encrypted_refresh_token = ?, updated_at = ? WHERE id = ?`,
        [acc.access, acc.refresh, now, acc.id]
      );
    }
    for (const s of reEncryptedSettingRows) {
      await tx.run(`UPDATE system_settings SET value = ?, updated_at = ? WHERE key = ?`, [
        s.value,
        now,
        s.key
      ]);
    }
    const existingMeta = await tx.get(
      `SELECT key FROM system_settings WHERE key = 'TOKEN_ENCRYPTION_KEY'`
    );
    const metaPayload = `kek-wrapped:${keyId}`;
    if (existingMeta) {
      await tx.run(
        `UPDATE system_settings SET value = ?, is_secret = 1, source = 'admin', updated_by = ?, updated_at = ? WHERE key = 'TOKEN_ENCRYPTION_KEY'`,
        [metaPayload, actor.email, now]
      );
    } else {
      await tx.run(
        `INSERT INTO system_settings (key, value, is_secret, source, updated_by, updated_at) VALUES ('TOKEN_ENCRYPTION_KEY', ?, 1, 'admin', ?, ?)`,
        [metaPayload, actor.email, now]
      );
    }
  });
  wrapTokenEncryptionKeyWithKek(nextRaw, actor.email);
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "admin_setting.encryption_key_rotated",
    resourceType: "system_settings",
    resourceId: "TOKEN_ENCRYPTION_KEY",
    details: `Rotated DEK (Key ID ${keyId}); re-encrypted ${reEncryptedAccountRows.length} account(s) and ${reEncryptedSettingRows.length} secret(s).`,
    ipAddress
  });
  return {
    keyId,
    maskedValue,
    reEncryptedAccounts: reEncryptedAccountRows.length,
    reEncryptedSettings: reEncryptedSettingRows.length
  };
}
async function updateAdminSetting(key, input, actor, ipAddress = "") {
  const meta = CATALOG_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  const rawValue = typeof input.value === "string" ? input.value.trim() : "";
  const db = await getDb();
  if (key === "TOKEN_ENCRYPTION_KEY") {
    const res = await rotateTokenEncryptionKey(rawValue, Boolean(input.generate), actor, ipAddress);
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "TOKEN_ENCRYPTION_KEY"),
      message: `TOKEN_ENCRYPTION_KEY rotated safely (${res.reEncryptedAccounts} LinkedIn account(s) and ${res.reEncryptedSettings} secret(s) re-encrypted under Key ID ${res.keyId}).`
    };
  }
  if (key === "SQLITE_PATH") {
    const inspection = inspectSqliteTargetPath(rawValue);
    if (!inspection.valid) {
      throw new Error(inspection.error || "Invalid SQLITE_PATH target.");
    }
    if (!inspection.sameAsActive && input.confirmSwitch !== true) {
      throw new Error(
        "Switching SQLITE_PATH requires explicit confirmation (confirmSwitch=true) because the application will point to a different database file on next restart."
      );
    }
    stageSqlitePathInBootstrap(rawValue, actor.email);
    await upsertDbSetting("SQLITE_PATH", rawValue, false, actor.email);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "SQLITE_PATH",
      details: `Staged SQLITE_PATH=${rawValue} (restart required=${!inspection.sameAsActive})`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "SQLITE_PATH"),
      pendingRestart: !inspection.sameAsActive,
      message: inspection.sameAsActive ? "SQLITE_PATH saved (matches active database)." : "SQLITE_PATH staged safely. Restart the application for the new database path to take effect."
    };
  }
  if (key === "SESSION_SECRET") {
    const nextSecret = input.generate ? crypto6.randomBytes(32).toString("hex") : rawValue;
    if (nextSecret.length < 32) {
      throw new Error("SESSION_SECRET must be at least 32 characters long.");
    }
    const encrypted = encryptSecret(nextSecret);
    const updatedAt = await upsertDbSetting("SESSION_SECRET", encrypted, true, actor.email);
    setRuntimeOverride("SESSION_SECRET", {
      value: nextSecret,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await db.run("DELETE FROM sessions");
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.session_secret_rotated",
      resourceType: "system_settings",
      resourceId: "SESSION_SECRET",
      details: "SESSION_SECRET updated; all previous sessions invalidated.",
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "SESSION_SECRET"),
      sessionRotated: true,
      message: "SESSION_SECRET rotated. All prior active sessions have been invalidated."
    };
  }
  if (key === "ADMIN_PASSCODE") {
    if (rawValue.length < 8) {
      throw new Error("ADMIN_PASSCODE must be at least 8 characters long.");
    }
    const hashed = await hashPassword(rawValue);
    const updatedAt = await upsertDbSetting("ADMIN_PASSCODE", hashed, true, actor.email);
    setRuntimeOverride("ADMIN_PASSCODE", {
      value: hashed,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    const adminEmail = getEffectiveAdminEmail();
    await db.run(`UPDATE users SET password_hash = ?, updated_at = ? WHERE LOWER(email) = ?`, [
      hashed,
      (/* @__PURE__ */ new Date()).toISOString(),
      adminEmail
    ]);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.passcode_updated",
      resourceType: "system_settings",
      resourceId: "ADMIN_PASSCODE",
      details: `Updated scrypt passcode hash for ${adminEmail}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "ADMIN_PASSCODE"),
      message: "Administrator passcode securely hashed with scrypt and saved."
    };
  }
  if (key === "ADMIN_EMAIL") {
    const normalized = rawValue.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new Error("Please enter a valid administrator email address.");
    }
    const prevEmail = getEffectiveAdminEmail();
    if (normalized !== prevEmail) {
      const conflict = await db.get(
        "SELECT id FROM users WHERE LOWER(email) = ? AND LOWER(email) <> ?",
        [normalized, prevEmail]
      );
      if (conflict) {
        throw new Error(`Another workspace user already uses ${normalized}.`);
      }
      await db.run(`UPDATE users SET email = ?, updated_at = ? WHERE LOWER(email) = ?`, [
        normalized,
        (/* @__PURE__ */ new Date()).toISOString(),
        prevEmail
      ]);
    }
    const updatedAt = await upsertDbSetting("ADMIN_EMAIL", normalized, false, actor.email);
    setRuntimeOverride("ADMIN_EMAIL", {
      value: normalized,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "ADMIN_EMAIL",
      details: `Updated primary ADMIN_EMAIL to ${normalized}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "ADMIN_EMAIL"),
      message: `Administrator email updated to ${normalized}.`
    };
  }
  if (key === "APP_URL") {
    if (!rawValue) {
      throw new Error("APP_URL cannot be empty. Use Reset to revert to runtime fallback.");
    }
    const normalized = sanitizeSafeHttpUrl(rawValue).replace(/\/+$/, "");
    const updatedAt = await upsertDbSetting("APP_URL", normalized, false, actor.email);
    setRuntimeOverride("APP_URL", {
      value: normalized,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "APP_URL",
      details: `Updated APP_URL=${normalized}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "APP_URL"),
      message: `APP_URL saved (${normalized}). Remember to add ${normalized}/auth/callback in LinkedIn Developer Portal.`
    };
  }
  if (key === "LINKEDIN_API_VERSION") {
    const check = validateLinkedInApiVersion(rawValue);
    if (!check.valid) {
      throw new Error(check.note);
    }
    const updatedAt = await upsertDbSetting("LINKEDIN_API_VERSION", check.version, false, actor.email);
    setRuntimeOverride("LINKEDIN_API_VERSION", {
      value: check.version,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "LINKEDIN_API_VERSION",
      details: `Updated LINKEDIN_API_VERSION=${check.version}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "LINKEDIN_API_VERSION"),
      message: check.documented ? `LinkedIn API version set to ${check.version}.` : `LinkedIn API version set to ${check.version} (${check.note}).`
    };
  }
  if (key === "NEWSPLUS_API_BASE") {
    if (!rawValue) {
      throw new Error("NEWSPLUS_API_BASE cannot be empty.");
    }
    const normalized = sanitizeSafeHttpUrl(rawValue).replace(/\/+$/, "");
    validateExternalHttpUrl(normalized);
    const updatedAt = await upsertDbSetting("NEWSPLUS_API_BASE", normalized, false, actor.email);
    setRuntimeOverride("NEWSPLUS_API_BASE", {
      value: normalized,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "NEWSPLUS_API_BASE",
      details: `Updated NEWSPLUS_API_BASE=${normalized}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "NEWSPLUS_API_BASE"),
      message: `News+ API endpoint saved (${normalized}).`
    };
  }
  if (key === "LINKEDIN_CLIENT_ID") {
    if (rawValue.length < 6) {
      throw new Error("LINKEDIN_CLIENT_ID appears invalid (too short).");
    }
    const updatedAt = await upsertDbSetting("LINKEDIN_CLIENT_ID", rawValue, false, actor.email);
    setRuntimeOverride("LINKEDIN_CLIENT_ID", {
      value: rawValue,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "LINKEDIN_CLIENT_ID",
      details: "Updated LINKEDIN_CLIENT_ID",
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "LINKEDIN_CLIENT_ID"),
      message: "LinkedIn Client ID saved."
    };
  }
  if (key === "LINKEDIN_CLIENT_SECRET" || key === "GEMINI_API_KEY") {
    if (rawValue.length < 8) {
      throw new Error(`${key} must be at least 8 characters.`);
    }
    const encrypted = encryptSecret(rawValue);
    const updatedAt = await upsertDbSetting(key, encrypted, true, actor.email);
    setRuntimeOverride(key, {
      value: rawValue,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.secret_updated",
      resourceType: "system_settings",
      resourceId: key,
      details: `Encrypted & updated ${key} (${maskSecretValue(rawValue)})`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key),
      message: `${key} encrypted and saved securely.`
    };
  }
  throw new Error(`Unhandled setting key: ${key}`);
}
async function resetAdminSetting(key, actor, ipAddress = "") {
  const meta = CATALOG_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  if (!meta.canReset) {
    throw new Error(
      `${key} cannot be deleted directly because stored OAuth tokens depend on it. Use Rotate Key instead.`
    );
  }
  const db = await getDb();
  await db.run("DELETE FROM system_settings WHERE key = ?", [key]);
  setRuntimeOverride(key, void 0);
  if (key === "SQLITE_PATH") {
    clearStagedSqlitePathInBootstrap();
  }
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "admin_setting.reset",
    resourceType: "system_settings",
    resourceId: key,
    details: `Cleared Admin Dashboard override for ${key}; reverted to env/default.`,
    ipAddress
  });
  const summaries = await getAdminSettingsSummaries();
  return {
    setting: summaries.find((s) => s.key === key),
    message: `${key} reverted to environment / default configuration.`
  };
}
async function bulkUpdateSafeAdminSettings(updates, actor, ipAddress = "") {
  const blockedKeys = [
    "SQLITE_PATH",
    "TOKEN_ENCRYPTION_KEY",
    "SESSION_SECRET",
    "ADMIN_PASSCODE"
  ];
  const entries = Object.entries(updates).filter(
    ([, val]) => typeof val === "string" && val.trim().length > 0
  );
  if (entries.length === 0) {
    throw new Error("No changed settings were provided.");
  }
  for (const [key] of entries) {
    if (!isValidAdminSettingKey(key)) {
      throw new Error(`Invalid setting key: ${key}`);
    }
    if (blockedKeys.includes(key)) {
      throw new Error(
        `${key} requires explicit confirmation/action and cannot be saved inside batch updates.`
      );
    }
  }
  const updatedKeys = [];
  for (const [key, val] of entries) {
    await updateAdminSetting(key, { value: val }, actor, ipAddress);
    updatedKeys.push(key);
  }
  return {
    updatedKeys,
    message: `Saved ${updatedKeys.length} setting(s): ${updatedKeys.join(", ")}.`
  };
}
async function saveServiceDiagnostic(diag) {
  const db = await getDb();
  const existing = await db.get(
    "SELECT service FROM service_diagnostics WHERE service = ?",
    [diag.service]
  );
  const detailsJson = JSON.stringify(diag.details || {});
  if (existing) {
    await db.run(
      `UPDATE service_diagnostics
       SET status = ?, config_saved = ?, config_valid = ?, service_reachable = ?, account_connected = ?,
           message = ?, latency_ms = ?, details_json = ?, checked_at = ?, checked_by = ?
       WHERE service = ?`,
      [
        diag.status,
        diag.configSaved ? 1 : 0,
        diag.configValid ? 1 : 0,
        diag.serviceReachable === null ? null : diag.serviceReachable ? 1 : 0,
        diag.accountConnected === null ? null : diag.accountConnected ? 1 : 0,
        diag.message,
        diag.latencyMs,
        detailsJson,
        diag.checkedAt,
        diag.checkedBy,
        diag.service
      ]
    );
  } else {
    await db.run(
      `INSERT INTO service_diagnostics (
         service, status, config_saved, config_valid, service_reachable, account_connected,
         message, latency_ms, details_json, checked_at, checked_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        diag.service,
        diag.status,
        diag.configSaved ? 1 : 0,
        diag.configValid ? 1 : 0,
        diag.serviceReachable === null ? null : diag.serviceReachable ? 1 : 0,
        diag.accountConnected === null ? null : diag.accountConnected ? 1 : 0,
        diag.message,
        diag.latencyMs,
        detailsJson,
        diag.checkedAt,
        diag.checkedBy
      ]
    );
  }
}
async function testLinkedInConnection(actor, ipAddress = "") {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  const verCheck = validateLinkedInApiVersion(resolveSettingValue("LINKEDIN_API_VERSION", [], DEFAULT_LINKEDIN_API_VERSION).value);
  const configSaved = Boolean(clientId && clientSecret);
  const configValid = configSaved && verCheck.valid;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const db = await getDb();
  const account = await db.get(
    `SELECT id, display_name, platform_account_id, encrypted_access_token, status, token_expires_at
     FROM social_accounts WHERE platform = 'linkedin' ORDER BY updated_at DESC LIMIT 1`
  );
  if (!configSaved) {
    const diag = {
      service: "linkedin",
      label: "LinkedIn API & Personal OAuth",
      status: "missing",
      statusLabel: statusToLabel("missing"),
      configSaved: false,
      configValid: false,
      serviceReachable: null,
      accountConnected: false,
      message: "Enter LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET before connecting LinkedIn.",
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { apiVersion: verCheck.version }
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  if (!verCheck.valid) {
    const diag = {
      service: "linkedin",
      label: "LinkedIn API & Personal OAuth",
      status: "invalid",
      statusLabel: statusToLabel("invalid"),
      configSaved: true,
      configValid: false,
      serviceReachable: null,
      accountConnected: account?.status === "connected",
      message: verCheck.note,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { apiVersion: verCheck.version }
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  if (!account || account.status === "disconnected" || !account.encrypted_access_token) {
    const diag = {
      service: "linkedin",
      label: "LinkedIn API & Personal OAuth",
      status: "ready",
      statusLabel: statusToLabel("ready"),
      configSaved: true,
      configValid: true,
      serviceReachable: null,
      accountConnected: false,
      message: "LinkedIn app credentials & API version are valid. Click Connect LinkedIn to authorize your personal profile.",
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { apiVersion: verCheck.version }
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  let accessToken = "";
  try {
    accessToken = decryptWithKey(account.encrypted_access_token, getEffectiveEncryptionKeyBuffer(), "v1");
  } catch {
    const diag = {
      service: "linkedin",
      label: "LinkedIn API & Personal OAuth",
      status: "connection_failed",
      statusLabel: statusToLabel("connection_failed"),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: false,
      message: "Stored LinkedIn OAuth token could not be decrypted with the current TOKEN_ENCRYPTION_KEY. Reconnect LinkedIn.",
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { apiVersion: verCheck.version, accountName: account.display_name }
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  const start = Date.now();
  try {
    const profile = await fetchLinkedInMemberProfile(accessToken);
    const latencyMs = Date.now() - start;
    const diag = {
      service: "linkedin",
      label: "LinkedIn API & Personal OAuth",
      status: "connected",
      statusLabel: statusToLabel("connected"),
      configSaved: true,
      configValid: true,
      serviceReachable: true,
      accountConnected: true,
      message: `Verified member token for ${profile.name} (${profile.sub}) via /v2/userinfo.`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: {
        apiVersion: verCheck.version,
        memberName: profile.name,
        memberSub: profile.sub
      }
    };
    await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_linkedin",
      resourceType: "service",
      resourceId: "linkedin",
      details: `Connected (${profile.name}, ${latencyMs}ms)`,
      ipAddress
    });
    return diag;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const errMsg = err instanceof Error ? err.message : "LinkedIn verification failed";
    if (errMsg.includes("(401)")) {
      await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
        now,
        account.id
      ]);
    }
    const diag = {
      service: "linkedin",
      label: "LinkedIn API & Personal OAuth",
      status: "connection_failed",
      statusLabel: statusToLabel("connection_failed"),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: false,
      message: `LinkedIn API probe failed: ${errMsg}`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { apiVersion: verCheck.version, accountName: account.display_name }
    };
    await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_linkedin_failed",
      resourceType: "service",
      resourceId: "linkedin",
      details: errMsg,
      ipAddress
    });
    return diag;
  }
}
async function testGeminiConnection(actor, overrideApiKey, ipAddress = "") {
  const effectiveKey = overrideApiKey !== void 0 ? overrideApiKey.trim() : getEffectiveGeminiApiKey();
  const isTestingUnsaved = overrideApiKey !== void 0 && overrideApiKey.trim().length > 0;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!effectiveKey || effectiveKey === "MY_GEMINI_API_KEY") {
    const diag = {
      service: "gemini",
      label: "Google Gemini AI Studio",
      status: "missing",
      statusLabel: statusToLabel("missing"),
      configSaved: false,
      configValid: false,
      serviceReachable: null,
      accountConnected: null,
      message: "GEMINI_API_KEY is not configured yet.",
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { model: GEMINI_MODEL_NAME }
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    return diag;
  }
  try {
    const result = await pingGeminiConnection(effectiveKey);
    const diag = {
      service: "gemini",
      label: "Google Gemini AI Studio",
      status: "connected",
      statusLabel: statusToLabel("connected"),
      configSaved: !isTestingUnsaved || Boolean(getEffectiveGeminiApiKey()),
      configValid: true,
      serviceReachable: true,
      accountConnected: null,
      message: `Gemini reachable (${result.model}) in ${result.latencyMs}ms.`,
      latencyMs: result.latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { model: result.model }
    };
    if (!isTestingUnsaved) {
      await saveServiceDiagnostic(diag);
    }
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_gemini",
      resourceType: "service",
      resourceId: "gemini",
      details: `Reachable (${result.model}, ${result.latencyMs}ms)`,
      ipAddress
    });
    return diag;
  } catch (err) {
    const rawErrMsg = err instanceof Error ? err.message : "Gemini API test failed";
    const errMsg = effectiveKey ? rawErrMsg.split(effectiveKey).join("[REDACTED]") : rawErrMsg;
    const diag = {
      service: "gemini",
      label: "Google Gemini AI Studio",
      status: "connection_failed",
      statusLabel: statusToLabel("connection_failed"),
      configSaved: !isTestingUnsaved || Boolean(getEffectiveGeminiApiKey()),
      configValid: false,
      serviceReachable: false,
      accountConnected: null,
      message: `Gemini API check failed: ${errMsg}`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { model: GEMINI_MODEL_NAME }
    };
    if (!isTestingUnsaved) {
      await saveServiceDiagnostic(diag);
    }
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_gemini_failed",
      resourceType: "service",
      resourceId: "gemini",
      details: errMsg.slice(0, 200),
      ipAddress
    });
    return diag;
  }
}
async function testNewsPlusConnection(actor, overrideBaseUrl, ipAddress = "") {
  const isTestingUnsaved = overrideBaseUrl !== void 0 && overrideBaseUrl.trim().length > 0;
  const rawBase = isTestingUnsaved ? overrideBaseUrl.trim() : getEffectiveNewsPlusBaseUrl();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let normalizedBase = "";
  try {
    normalizedBase = sanitizeSafeHttpUrl(rawBase).replace(/\/+$/, "");
    validateExternalHttpUrl(normalizedBase);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid NEWSPLUS_API_BASE URL";
    const diag = {
      service: "newsplus",
      label: "News+ Editorial API",
      status: "invalid",
      statusLabel: statusToLabel("invalid"),
      configSaved: Boolean(getEffectiveNewsPlusBaseUrl()),
      configValid: false,
      serviceReachable: false,
      accountConnected: null,
      message: msg,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { baseUrl: rawBase }
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    return diag;
  }
  const endpoint = `${normalizedBase}/api/articles?limit=1`;
  const start = Date.now();
  try {
    const resp = await fetch(endpoint, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(1e4)
    });
    const latencyMs = Date.now() - start;
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from ${endpoint}`);
    }
    const payload = await resp.json();
    if (!Array.isArray(payload.articles)) {
      throw new Error("Endpoint responded without an articles array.");
    }
    const sampleTitle = payload.articles[0]?.title ? String(payload.articles[0].title).slice(0, 120) : "";
    const diag = {
      service: "newsplus",
      label: "News+ Editorial API",
      status: "connected",
      statusLabel: statusToLabel("connected"),
      configSaved: true,
      configValid: true,
      serviceReachable: true,
      accountConnected: null,
      message: `News+ feed reachable (${payload.articles.length} sample article returned in ${latencyMs}ms).`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: {
        baseUrl: normalizedBase,
        sampleCount: payload.articles.length,
        sampleTitle
      }
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_newsplus",
      resourceType: "service",
      resourceId: "newsplus",
      details: `Reachable (${normalizedBase}, ${latencyMs}ms)`,
      ipAddress
    });
    return diag;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : "News+ connectivity check failed";
    const diag = {
      service: "newsplus",
      label: "News+ Editorial API",
      status: "connection_failed",
      statusLabel: statusToLabel("connection_failed"),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: null,
      message: `News+ API unreachable: ${msg}`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { baseUrl: normalizedBase }
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_newsplus_failed",
      resourceType: "service",
      resourceId: "newsplus",
      details: msg.slice(0, 200),
      ipAddress
    });
    return diag;
  }
}
async function getAdminSettingsPayload() {
  const db = await getDb();
  const settings = await getAdminSettingsSummaries();
  const environment = getEnvironmentStatus();
  const sqliteInspection = inspectSqliteTargetPath(getConfiguredSqlitePath().value);
  const storedDiags = await db.query("SELECT * FROM service_diagnostics");
  const diagMap = new Map(storedDiags.map((r) => [r.service, r]));
  const latestLinkedInAccount = await db.get(
    `SELECT status, display_name FROM social_accounts WHERE platform = 'linkedin' ORDER BY updated_at DESC LIMIT 1`
  );
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  const liVer = validateLinkedInApiVersion(
    resolveSettingValue("LINKEDIN_API_VERSION", [], DEFAULT_LINKEDIN_API_VERSION).value
  );
  const liSaved = Boolean(clientId && clientSecret);
  const liValid = liSaved && liVer.valid;
  const liConnected = latestLinkedInAccount?.status === "connected";
  const storedLi = diagMap.get("linkedin");
  let liStatus = "missing";
  let liMessage = "Enter LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to enable OAuth.";
  if (!liSaved) {
    liStatus = "missing";
  } else if (!liValid) {
    liStatus = "invalid";
    liMessage = liVer.note;
  } else if (liConnected) {
    if (storedLi?.service_reachable === 0 || storedLi?.service_reachable === false) {
      liStatus = "connection_failed";
      liMessage = storedLi.message;
    } else {
      liStatus = "connected";
      liMessage = `Connected as ${latestLinkedInAccount?.display_name || "LinkedIn Member"} (API v${liVer.version}).`;
    }
  } else if (latestLinkedInAccount?.status === "expired") {
    liStatus = "connection_failed";
    liMessage = "LinkedIn token expired. Reconnect LinkedIn OAuth.";
  } else {
    liStatus = "ready";
    liMessage = "App credentials valid. Click Connect LinkedIn to authorize personal profile.";
  }
  const geminiKey = getEffectiveGeminiApiKey();
  const storedGemini = diagMap.get("gemini");
  let geminiStatus = "missing";
  let geminiMessage = "Add GEMINI_API_KEY to enable AI Content Studio.";
  if (geminiKey) {
    if (storedGemini?.service_reachable === 1 || storedGemini?.service_reachable === true) {
      geminiStatus = "connected";
      geminiMessage = storedGemini.message;
    } else if (storedGemini?.service_reachable === 0 || storedGemini?.service_reachable === false) {
      geminiStatus = "connection_failed";
      geminiMessage = storedGemini.message;
    } else {
      geminiStatus = "ready";
      geminiMessage = "API key saved. Run Test Connection to verify reachability.";
    }
  }
  const newsBase = getEffectiveNewsPlusBaseUrl();
  let newsValid = false;
  let newsErr = "";
  try {
    validateExternalHttpUrl(newsBase);
    newsValid = true;
  } catch (e) {
    newsErr = e instanceof Error ? e.message : "Invalid News+ URL";
  }
  const storedNews = diagMap.get("newsplus");
  let newsStatus = newsValid ? "ready" : "invalid";
  let newsMessage = newsValid ? `Configured: ${newsBase}/api/articles` : newsErr;
  if (newsValid && storedNews) {
    if (storedNews.service_reachable === 1 || storedNews.service_reachable === true) {
      newsStatus = "connected";
      newsMessage = storedNews.message;
    } else if (storedNews.service_reachable === 0 || storedNews.service_reachable === false) {
      newsStatus = "connection_failed";
      newsMessage = storedNews.message;
    }
  }
  const dbStatus = environment.sqliteRestartRequired ? "restart_required" : "connected";
  const dbMessage = environment.sqliteRestartRequired ? `Restart required to switch SQLite database from ${environment.activeSqlitePath} to ${environment.configuredSqlitePath}.` : environment.databaseDialect === "postgres" ? "PostgreSQL connection active and migrations verified." : `SQLite active at ${environment.activeSqlitePath}`;
  const services = [
    {
      service: "linkedin",
      label: "LinkedIn API & Personal OAuth",
      status: liStatus,
      statusLabel: statusToLabel(liStatus),
      configSaved: liSaved,
      configValid: liValid,
      serviceReachable: storedLi?.service_reachable === null || storedLi?.service_reachable === void 0 ? null : Boolean(storedLi.service_reachable),
      accountConnected: liConnected,
      message: liMessage,
      latencyMs: storedLi?.latency_ms ?? null,
      checkedAt: storedLi?.checked_at ?? null,
      checkedBy: storedLi?.checked_by ?? "",
      details: { apiVersion: liVer.version }
    },
    {
      service: "gemini",
      label: "Google Gemini AI Studio",
      status: geminiStatus,
      statusLabel: statusToLabel(geminiStatus),
      configSaved: Boolean(geminiKey),
      configValid: Boolean(geminiKey),
      serviceReachable: storedGemini?.service_reachable === null || storedGemini?.service_reachable === void 0 ? null : Boolean(storedGemini.service_reachable),
      accountConnected: null,
      message: geminiMessage,
      latencyMs: storedGemini?.latency_ms ?? null,
      checkedAt: storedGemini?.checked_at ?? null,
      checkedBy: storedGemini?.checked_by ?? "",
      details: { model: GEMINI_MODEL_NAME }
    },
    {
      service: "newsplus",
      label: "News+ Editorial API",
      status: newsStatus,
      statusLabel: statusToLabel(newsStatus),
      configSaved: Boolean(newsBase),
      configValid: newsValid,
      serviceReachable: storedNews?.service_reachable === null || storedNews?.service_reachable === void 0 ? null : Boolean(storedNews.service_reachable),
      accountConnected: null,
      message: newsMessage,
      latencyMs: storedNews?.latency_ms ?? null,
      checkedAt: storedNews?.checked_at ?? null,
      checkedBy: storedNews?.checked_by ?? "",
      details: { baseUrl: newsBase }
    },
    {
      service: "database",
      label: environment.databaseDialect === "postgres" ? "PostgreSQL Database" : "SQLite Database",
      status: dbStatus,
      statusLabel: statusToLabel(dbStatus),
      configSaved: true,
      configValid: sqliteInspection.valid || environment.databaseDialect === "postgres",
      serviceReachable: true,
      accountConnected: null,
      message: dbMessage,
      latencyMs: null,
      checkedAt: null,
      checkedBy: "system",
      details: {
        dialect: environment.databaseDialect,
        activePath: environment.activeSqlitePath,
        configuredPath: environment.configuredSqlitePath
      }
    }
  ];
  const restartRequiredKeys = settings.filter((s) => s.pendingRestart).map((s) => s.key);
  return {
    settings,
    services,
    environment,
    sqliteInspection,
    restartRequiredKeys
  };
}

// server/worker.ts
import "dotenv/config";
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

// server.ts
var SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1e3;
var BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "none",
  path: "/"
};
var STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "none",
  path: "/auth/callback"
};
function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) return fwd.split(",")[0].trim();
  return req.ip || "";
}
async function resolveSessionUser(req) {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME] || (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7).trim() : void 0);
  if (!rawToken) return null;
  const db = await getDb();
  const tokenHash = hashToken(rawToken);
  const row = await db.get(
    `SELECT s.user_id, s.expires_at, u.email, u.name, u.role, u.active, u.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash]
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now() || !row.active) {
    await db.run("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
    return null;
  }
  return {
    id: row.user_id,
    email: row.email,
    name: row.name,
    role: row.role,
    active: Boolean(row.active),
    createdAt: row.created_at
  };
}
function requireOriginForCookieMutation(req, res, next) {
  const usesBearer = Boolean(req.headers.authorization?.startsWith("Bearer "));
  if (!usesBearer && !isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: "Forbidden request origin" });
    return;
  }
  next();
}
function requireAuth(action) {
  return async (req, res, next) => {
    const user = await resolveSessionUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (action && !canUserPerform(user.role, action)) {
      res.status(403).json({ error: `Role '${user.role}' is not permitted to perform '${action}'` });
      return;
    }
    req.authUser = user;
    next();
  };
}
async function createSessionForUser(userId) {
  const db = await getDb();
  const rawToken = crypto7.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  await db.run(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
    [crypto7.randomUUID(), userId, hashToken(rawToken), expiresAt]
  );
  return rawToken;
}
function mapPostRow(row) {
  let hashtags = [];
  let mediaUrls = [];
  try {
    hashtags = JSON.parse(String(row["hashtags_json"] || "[]"));
  } catch {
    hashtags = [];
  }
  try {
    mediaUrls = JSON.parse(String(row["media_urls_json"] || "[]"));
  } catch {
    mediaUrls = [];
  }
  return {
    id: String(row["id"]),
    title: String(row["title"] || ""),
    content: String(row["content"] || ""),
    hashtags,
    mediaUrls,
    articleId: row["article_id"] ? String(row["article_id"]) : null,
    articleUrl: String(row["article_url"] || ""),
    articleTitle: String(row["article_title"] || ""),
    articleSummary: String(row["article_summary"] || ""),
    articleImageUrl: String(row["article_image_url"] || ""),
    accountId: row["account_id"] ? String(row["account_id"]) : null,
    accountName: row["account_name"] ? String(row["account_name"]) : void 0,
    platform: "linkedin",
    status: String(row["status"]),
    aiGenerated: Boolean(row["ai_generated"]),
    approvalRequired: Boolean(row["approval_required"]),
    approvedBy: row["approved_by"] ? String(row["approved_by"]) : null,
    approvedAt: row["approved_at"] ? String(row["approved_at"]) : null,
    scheduledAt: row["scheduled_at"] ? String(row["scheduled_at"]) : null,
    publishedAt: row["published_at"] ? String(row["published_at"]) : null,
    platformPostId: String(row["platform_post_id"] || ""),
    errorMessage: String(row["error_message"] || ""),
    retryCount: Number(row["retry_count"] ?? 0),
    idempotencyKey: String(row["idempotency_key"] || ""),
    createdBy: String(row["created_by"] || ""),
    createdAt: String(row["created_at"] || ""),
    updatedAt: String(row["updated_at"] || "")
  };
}
function mapAccountRow(row) {
  return {
    id: String(row["id"]),
    platform: "linkedin",
    accountType: String(row["account_type"] || "personal"),
    platformAccountId: String(row["platform_account_id"] || ""),
    profileUrl: String(row["profile_url"] || ""),
    displayName: String(row["display_name"] || ""),
    email: String(row["email"] || ""),
    avatarUrl: String(row["avatar_url"] || ""),
    scopes: String(row["scopes"] || ""),
    status: String(row["status"] || "disconnected"),
    tokenExpiresAt: row["token_expires_at"] ? String(row["token_expires_at"]) : null,
    hasRefreshToken: Boolean(row["encrypted_refresh_token"]),
    createdAt: String(row["created_at"] || ""),
    updatedAt: String(row["updated_at"] || "")
  };
}
async function createApp() {
  await getDb();
  await hydrateRuntimeConfigCache();
  if (process.env["NEWSPLUS_NO_AUTOSTART"] !== "1") {
    logStartupConfigWarnings();
  }
  const app = express();
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });
  app.use(express.json({ limit: "15mb" }));
  app.use(cookieParser());
  app.use("/api", (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    requireOriginForCookieMutation(req, res, next);
  });
  app.get("/api/health", async (_req, res) => {
    const db = await getDb();
    res.json({ ok: true, dialect: db.dialect, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  });
  app.get("/api/system/env-status", requireAuth("manage_settings"), (_req, res) => {
    res.json(getEnvironmentStatus());
  });
  app.get("/api/auth/session", async (req, res) => {
    const db = await getDb();
    const userCountRow = await db.get("SELECT COUNT(*) as cnt FROM users");
    const userCount = Number(userCountRow?.cnt ?? 0);
    const passcodeStatus = getEffectiveAdminPasscodeStatus();
    const passcodeConfigured = passcodeStatus.source !== "unset";
    const user = await resolveSessionUser(req);
    res.json({
      needsSetup: userCount === 0 && !passcodeConfigured,
      envPasscodeConfigured: passcodeConfigured,
      authenticated: Boolean(user),
      user,
      defaultAdminEmail: getEffectiveAdminEmail()
    });
  });
  app.post("/api/auth/setup", async (req, res) => {
    const limit = checkRateLimit(`setup:${getClientIp(req)}`, 10, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: "Too many setup attempts. Try again shortly." });
      return;
    }
    if (getEffectiveAdminPasscodeStatus().source !== "unset") {
      res.status(403).json({ error: "Setup is locked because ADMIN_PASSCODE is configured." });
      return;
    }
    const db = await getDb();
    const existing = await db.get("SELECT COUNT(*) as cnt FROM users");
    if (Number(existing?.cnt ?? 0) > 0) {
      res.status(403).json({ error: "Workspace admin has already been claimed." });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const name = String(req.body?.name || "").trim();
    const password = String(req.body?.password || "");
    if (!email || !email.includes("@")) {
      res.status(400).json({ error: "Please enter a valid admin email address." });
      return;
    }
    if (!name || name.length < 2) {
      res.status(400).json({ error: "Please enter your full name." });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: "Admin password must be at least 8 characters." });
      return;
    }
    const userId = crypto7.randomUUID();
    const passwordHash = await hashPassword(password);
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, 'admin', ?, 1)`,
      [userId, email, name, passwordHash]
    );
    const sessionToken = await createSessionForUser(userId);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: SESSION_DURATION_MS
    });
    await recordAuditLog({
      actorId: userId,
      actorEmail: email,
      action: "auth.admin_claimed",
      resourceType: "user",
      resourceId: userId,
      ipAddress: getClientIp(req)
    });
    res.status(201).json({
      user: {
        id: userId,
        email,
        name,
        role: "admin",
        active: true,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      }
    });
  });
  app.post("/api/auth/login", async (req, res) => {
    const limit = checkRateLimit(`login:${getClientIp(req)}`, 15, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit exceeded. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!email || !password) {
      res.status(400).json({ error: "Email and password are required." });
      return;
    }
    const db = await getDb();
    const passcodeStatus = getEffectiveAdminPasscodeStatus();
    const effectiveAdminEmail = getEffectiveAdminEmail();
    let user = await db.get("SELECT * FROM users WHERE LOWER(email) = ?", [email]);
    let passcodeMatched = false;
    if (email === effectiveAdminEmail) {
      if (passcodeStatus.source === "admin" && passcodeStatus.hash) {
        passcodeMatched = await verifyPassword(password, passcodeStatus.hash);
      } else if (passcodeStatus.source === "env" && passcodeStatus.envPlain) {
        passcodeMatched = timingSafeEqualStrings(password, passcodeStatus.envPlain);
      }
    }
    if (passcodeMatched) {
      if (!user) {
        const adminId = crypto7.randomUUID();
        const pwHash = await hashPassword(password);
        await db.run(
          `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'Julius Musoni', 'admin', ?, 1)`,
          [adminId, email, pwHash]
        );
        user = await db.get("SELECT * FROM users WHERE id = ?", [adminId]);
      } else if (!user.active) {
        res.status(401).json({ error: "Invalid credentials." });
        return;
      }
    } else {
      if (!user || !user.active) {
        res.status(401).json({ error: "Invalid credentials." });
        return;
      }
      const valid = await verifyPassword(password, user.password_hash);
      if (!valid) {
        res.status(401).json({ error: "Invalid credentials." });
        return;
      }
    }
    if (!user) {
      res.status(401).json({ error: "Invalid credentials." });
      return;
    }
    const sessionToken = await createSessionForUser(user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: SESSION_DURATION_MS
    });
    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      action: "auth.login",
      resourceType: "user",
      resourceId: user.id,
      ipAddress: getClientIp(req)
    });
    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        active: Boolean(user.active),
        createdAt: user.created_at
      }
    });
  });
  app.post("/api/auth/logout", async (req, res) => {
    const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
    if (rawToken) {
      const db = await getDb();
      await db.run("DELETE FROM sessions WHERE token_hash = ?", [hashToken(rawToken)]);
    }
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    res.json({ ok: true });
  });
  app.get("/api/users", requireAuth("manage_users"), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      "SELECT id, email, name, role, active, created_at FROM users ORDER BY created_at ASC"
    );
    res.json({
      users: rows.map((r) => ({
        id: String(r["id"]),
        email: String(r["email"]),
        name: String(r["name"]),
        role: String(r["role"]),
        active: Boolean(r["active"]),
        createdAt: String(r["created_at"])
      }))
    });
  });
  app.post("/api/users", requireAuth("manage_users"), async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const name = String(req.body?.name || "").trim();
    const role = String(req.body?.role || "editor");
    const password = String(req.body?.password || "");
    if (!email || !email.includes("@") || !name || password.length < 8) {
      res.status(400).json({ error: "Valid email, name, and 8+ character password are required." });
      return;
    }
    if (!["admin", "editor", "viewer"].includes(role)) {
      res.status(400).json({ error: "Invalid role." });
      return;
    }
    const db = await getDb();
    const existing = await db.get("SELECT id FROM users WHERE LOWER(email) = ?", [email]);
    if (existing) {
      res.status(409).json({ error: "A user with that email already exists." });
      return;
    }
    const id = crypto7.randomUUID();
    const passwordHash = await hashPassword(password);
    await db.run(
      "INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, ?, ?, 1)",
      [id, email, name, role, passwordHash]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "user.created",
      resourceType: "user",
      resourceId: id,
      details: `${email} (${role})`,
      ipAddress: getClientIp(req)
    });
    res.status(201).json({
      user: { id, email, name, role, active: true, createdAt: (/* @__PURE__ */ new Date()).toISOString() }
    });
  });
  app.patch("/api/users/:id", requireAuth("manage_users"), async (req, res) => {
    const targetId = String(req.params["id"] || "");
    const role = req.body?.role;
    const active = req.body?.active;
    if (targetId === req.authUser?.id && active === false) {
      res.status(400).json({ error: "You cannot deactivate your own active admin session." });
      return;
    }
    const db = await getDb();
    const target = await db.get(
      "SELECT id, role, active FROM users WHERE id = ?",
      [targetId]
    );
    if (!target) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    const nextRole = role && ["admin", "editor", "viewer"].includes(role) ? role : target.role;
    const nextActive = typeof active === "boolean" ? active : Boolean(target.active);
    await db.run("UPDATE users SET role = ?, active = ?, updated_at = ? WHERE id = ?", [
      nextRole,
      nextActive ? 1 : 0,
      (/* @__PURE__ */ new Date()).toISOString(),
      targetId
    ]);
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "user.updated",
      resourceType: "user",
      resourceId: targetId,
      details: `role=${nextRole}, active=${nextActive}`,
      ipAddress: getClientIp(req)
    });
    res.json({ ok: true });
  });
  app.get("/api/linkedin/config", requireAuth("view_workspace"), async (_req, res) => {
    const settings = await loadAppSettings();
    res.json({
      configured: isLinkedInConfigured(),
      redirectUri: getLinkedInRedirectUri(),
      apiVersion: getLinkedInApiVersion(),
      scopes: LINKEDIN_OAUTH_SCOPES,
      targetProfileUrl: settings.target_linkedin_profile_url
    });
  });
  app.get("/api/linkedin/auth-url", requireAuth("manage_accounts"), async (req, res) => {
    if (!isLinkedInConfigured()) {
      res.status(400).json({
        error: "LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are not configured on the server yet. See Settings > LinkedIn Setup."
      });
      return;
    }
    const { state, nonce } = await createOAuthState(req.authUser.id);
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1e3
    });
    const url = buildLinkedInAuthorizeUrl(state);
    res.json({ url });
  });
  app.get(["/auth/callback", "/auth/callback/"], async (req, res) => {
    const errorParam = typeof req.query["error"] === "string" ? req.query["error"] : void 0;
    const errorDesc = typeof req.query["error_description"] === "string" ? req.query["error_description"] : void 0;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : void 0;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : void 0;
    const stateNonce = req.cookies?.[OAUTH_STATE_COOKIE_NAME];
    res.clearCookie(OAUTH_STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);
    const stateCheck = await consumeOAuthState(state, stateNonce);
    if (errorParam || !code || !stateCheck.valid || !stateCheck.userId) {
      res.status(400).type("html").send(renderOAuthCallbackHtml(false, errorDesc || errorParam || "Invalid or expired OAuth state"));
      return;
    }
    try {
      const tokenData = await exchangeLinkedInCode(code);
      const profile = await fetchLinkedInMemberProfile(tokenData.access_token);
      const db = await getDb();
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const expiresAt = new Date(Date.now() + tokenData.expires_in * 1e3).toISOString();
      const encAccess = encryptSecret(tokenData.access_token);
      const encRefresh = tokenData.refresh_token ? encryptSecret(tokenData.refresh_token) : "";
      const scopes = tokenData.scope || LINKEDIN_OAUTH_SCOPES.join(" ");
      const settings = await loadAppSettings();
      const existing = await db.get(
        `SELECT id FROM social_accounts WHERE platform = 'linkedin' AND platform_account_id = ?`,
        [profile.sub]
      );
      let accountId = existing?.id;
      if (accountId) {
        await db.run(
          `UPDATE social_accounts
           SET display_name = ?, email = ?, avatar_url = ?, encrypted_access_token = ?,
               encrypted_refresh_token = ?, token_expires_at = ?, scopes = ?,
               status = 'connected', connected_by = ?, updated_at = ?
           WHERE id = ?`,
          [
            profile.name,
            profile.email,
            profile.picture,
            encAccess,
            encRefresh,
            expiresAt,
            scopes,
            stateCheck.userId,
            now,
            accountId
          ]
        );
      } else {
        accountId = crypto7.randomUUID();
        await db.run(
          `INSERT INTO social_accounts (
             id, platform, account_type, platform_account_id, profile_url,
             display_name, email, avatar_url, encrypted_access_token,
             encrypted_refresh_token, token_expires_at, scopes, status,
             connected_by, created_at, updated_at
           ) VALUES (?, 'linkedin', 'personal', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?)`,
          [
            accountId,
            profile.sub,
            settings.target_linkedin_profile_url,
            profile.name,
            profile.email,
            profile.picture,
            encAccess,
            encRefresh,
            expiresAt,
            scopes,
            stateCheck.userId,
            now,
            now
          ]
        );
      }
      await recordAuditLog({
        actorId: stateCheck.userId,
        actorEmail: profile.email,
        action: "linkedin.account_connected",
        resourceType: "social_account",
        resourceId: accountId,
        details: `Connected LinkedIn member ${profile.name} (${profile.sub})`,
        ipAddress: getClientIp(req)
      });
      res.type("html").send(renderOAuthCallbackHtml(true));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "LinkedIn token exchange failed";
      console.error("LinkedIn OAuth callback error:", err);
      res.status(500).type("html").send(renderOAuthCallbackHtml(false, msg));
    }
  });
  app.get("/api/accounts", requireAuth("view_workspace"), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              status, created_at, updated_at
       FROM social_accounts
       ORDER BY updated_at DESC`
    );
    res.json({ accounts: rows.map(mapAccountRow) });
  });
  app.post(
    "/api/accounts/:id/disconnect",
    requireAuth("manage_accounts"),
    async (req, res) => {
      const accountId = String(req.params["id"] || "");
      const db = await getDb();
      const account = await db.get(
        "SELECT id, display_name FROM social_accounts WHERE id = ?",
        [accountId]
      );
      if (!account) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      await db.run(
        `UPDATE social_accounts
         SET status = 'disconnected', encrypted_access_token = '', encrypted_refresh_token = '', updated_at = ?
         WHERE id = ?`,
        [(/* @__PURE__ */ new Date()).toISOString(), accountId]
      );
      await recordAuditLog({
        actorId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        action: "linkedin.account_disconnected",
        resourceType: "social_account",
        resourceId: accountId,
        details: `Disconnected ${account.display_name}`,
        ipAddress: getClientIp(req)
      });
      res.json({ ok: true });
    }
  );
  app.get("/api/dashboard", requireAuth("view_workspace"), async (_req, res) => {
    const db = await getDb();
    const postCountsRows = await db.query(
      "SELECT status, COUNT(*) as cnt FROM posts GROUP BY status"
    );
    const countMap = /* @__PURE__ */ new Map();
    for (const r of postCountsRows) {
      countMap.set(r.status, Number(r.cnt));
    }
    const accountsRows = await db.query(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              status, created_at, updated_at
       FROM social_accounts ORDER BY updated_at DESC`
    );
    const historyRows = await db.query(
      "SELECT * FROM publishing_history ORDER BY published_at DESC LIMIT 8"
    );
    const upcomingRows = await db.query(
      `SELECT p.*, sa.display_name as account_name
       FROM posts p
       LEFT JOIN social_accounts sa ON sa.id = p.account_id
       WHERE p.status = 'scheduled'
       ORDER BY p.scheduled_at ASC LIMIT 8`
    );
    const historyTotals = await db.query(
      "SELECT status, COUNT(*) as cnt FROM publishing_history GROUP BY status"
    );
    let histPub = 0;
    let histFail = 0;
    for (const r of historyTotals) {
      if (r.status === "published") histPub = Number(r.cnt);
      if (r.status === "failed") histFail = Number(r.cnt);
    }
    const totalAttempts = histPub + histFail;
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1e3).toISOString();
    const recentPubRow = await db.get(
      `SELECT COUNT(*) as cnt FROM publishing_history WHERE status = 'published' AND published_at >= ?`,
      [sevenDaysAgo]
    );
    const articlesCountRow = await db.get("SELECT COUNT(*) as cnt FROM news_articles");
    const summary = {
      counts: {
        total: (countMap.get("published") ?? 0) + (countMap.get("scheduled") ?? 0) + (countMap.get("draft") ?? 0) + (countMap.get("pending_approval") ?? 0) + (countMap.get("publishing") ?? 0) + (countMap.get("failed") ?? 0),
        published: countMap.get("published") ?? 0,
        scheduled: countMap.get("scheduled") ?? 0,
        drafts: countMap.get("draft") ?? 0,
        pendingApproval: countMap.get("pending_approval") ?? 0,
        failed: countMap.get("failed") ?? 0
      },
      connectedAccounts: accountsRows.map(mapAccountRow),
      recentActivity: historyRows.map((r) => ({
        id: String(r["id"]),
        postId: String(r["post_id"]),
        accountId: r["account_id"] ? String(r["account_id"]) : null,
        platform: String(r["platform"]),
        accountName: String(r["account_name"] || ""),
        postContent: String(r["post_content"] || ""),
        articleUrl: String(r["article_url"] || ""),
        articleTitle: String(r["article_title"] || ""),
        status: String(r["status"]),
        platformPostId: String(r["platform_post_id"] || ""),
        errorDetails: String(r["error_details"] || ""),
        approvedBy: String(r["approved_by"] || ""),
        publishedAt: String(r["published_at"] || ""),
        createdAt: String(r["created_at"] || "")
      })),
      upcomingScheduled: upcomingRows.map(mapPostRow),
      performance: {
        successRate: totalAttempts > 0 ? Math.round(histPub / totalAttempts * 100) : 100,
        totalAttempts,
        publishedLast7Days: Number(recentPubRow?.cnt ?? 0),
        articlesSynced: Number(articlesCountRow?.cnt ?? 0),
        note: "LinkedIn personal profile OAuth (w_member_social) provides post IDs and delivery status; impression analytics require LinkedIn Marketing Developer Platform organization permissions."
      }
    };
    res.json(summary);
  });
  app.get("/api/articles", requireAuth("view_workspace"), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      `SELECT a.*, p.id as linked_post_id
       FROM news_articles a
       LEFT JOIN posts p ON p.article_id = a.id AND p.status <> 'cancelled'
       ORDER BY a.published_at DESC, a.fetched_at DESC
       LIMIT 60`
    );
    res.json({
      articles: rows.map((r) => ({
        id: String(r["id"]),
        externalId: String(r["external_id"]),
        title: String(r["title"]),
        articleUrl: String(r["article_url"]),
        originalUrl: String(r["original_url"] || ""),
        summary: String(r["summary"] || ""),
        imageUrl: String(r["image_url"] || ""),
        category: String(r["category"] || ""),
        region: String(r["region"] || ""),
        publisherName: String(r["publisher_name"] || "News+"),
        publishedAt: r["published_at"] ? String(r["published_at"]) : null,
        fetchedAt: String(r["fetched_at"] || ""),
        status: String(r["status"] || "new"),
        linkedPostId: r["linked_post_id"] ? String(r["linked_post_id"]) : null
      }))
    });
  });
  app.post("/api/articles/sync", requireAuth("sync_articles"), async (req, res) => {
    const limit = checkRateLimit(`sync:${req.authUser.id}`, 10, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Please wait ${limit.retryAfterSec}s before syncing again.` });
      return;
    }
    try {
      const count = Math.min(Math.max(Number(req.body?.limit ?? 25), 5), 50);
      const result = await syncNewsPlusArticles(count);
      await recordAuditLog({
        actorId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        action: "articles.synced",
        resourceType: "news_articles",
        details: `Fetched ${result.fetched}, inserted ${result.inserted}, updated ${result.updated}`,
        ipAddress: getClientIp(req)
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to sync News+ articles";
      res.status(502).json({ error: msg });
    }
  });
  app.post("/api/articles/:id/draft", requireAuth("create_post"), async (req, res) => {
    try {
      const articleId = String(req.params["id"] || "");
      const useAi = Boolean(req.body?.useAi);
      if (useAi && !canUserPerform(req.authUser.role, "use_ai")) {
        res.status(403).json({ error: "Not permitted to use AI generation." });
        return;
      }
      const result = await createDraftFromNewsArticle({
        articleId,
        actorId: req.authUser.id,
        actorEmail: req.authUser.email,
        useAi,
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0,
        accountId: typeof req.body?.accountId === "string" ? req.body.accountId : null
      });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create draft from article";
      res.status(400).json({ error: msg });
    }
  });
  app.post("/api/articles/:id/ignore", requireAuth("sync_articles"), async (req, res) => {
    const articleId = String(req.params["id"] || "");
    const db = await getDb();
    await db.run(`UPDATE news_articles SET status = 'ignored' WHERE id = ?`, [articleId]);
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "article.ignored",
      resourceType: "news_article",
      resourceId: articleId,
      ipAddress: getClientIp(req)
    });
    res.json({ ok: true });
  });
  app.post("/api/ai/generate", requireAuth("use_ai"), async (req, res) => {
    const limit = checkRateLimit(`ai:${req.authUser.id}`, 20, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `AI rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const topic = String(req.body?.topic || "").trim();
    if (!topic) {
      res.status(400).json({ error: "Please provide a topic or brief for AI generation." });
      return;
    }
    try {
      const result = await generateTopicLinkedInPost({
        topic,
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0,
        audience: typeof req.body?.audience === "string" ? req.body.audience : void 0,
        includeUrl: typeof req.body?.includeUrl === "string" ? req.body.includeUrl : void 0
      });
      res.json({ content: result.content, hashtags: normalizeHashtags(result.hashtags) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gemini AI generation failed";
      res.status(500).json({ error: msg });
    }
  });
  app.post("/api/ai/transform", requireAuth("use_ai"), async (req, res) => {
    const limit = checkRateLimit(`ai:${req.authUser.id}`, 25, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `AI rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const content = String(req.body?.content || "").trim();
    const mode = String(req.body?.mode || "improve");
    if (!content) {
      res.status(400).json({ error: "Post content is required before transforming." });
      return;
    }
    if (!["rewrite", "shorten", "improve", "hashtags"].includes(mode)) {
      res.status(400).json({ error: "Unsupported AI transform mode." });
      return;
    }
    try {
      const result = await transformPostContent({
        content,
        mode,
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0
      });
      res.json({ content: result.content, hashtags: normalizeHashtags(result.hashtags) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gemini AI transformation failed";
      res.status(500).json({ error: msg });
    }
  });
  app.post("/api/uploads", requireAuth("create_post"), async (req, res) => {
    const dataUrl = String(req.body?.dataUrl || "");
    const match = /^data:(image\/(?:jpeg|jpg|png|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: "Invalid image payload. LinkedIn Images API supports JPEG, PNG, and GIF." });
      return;
    }
    const mime = match[1];
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.byteLength === 0 || buffer.byteLength > 5 * 1024 * 1024) {
      res.status(400).json({ error: "Image must be between 1 byte and 5 MB." });
      return;
    }
    const ext = mime.includes("png") ? ".png" : mime.includes("gif") ? ".gif" : ".jpg";
    const filename = `${crypto7.randomUUID()}${ext}`;
    const uploadsDir = getUploadsDir();
    const targetPath = path6.resolve(uploadsDir, filename);
    if (!targetPath.startsWith(uploadsDir + path6.sep)) {
      res.status(400).json({ error: "Invalid upload path." });
      return;
    }
    fs5.writeFileSync(targetPath, buffer);
    res.status(201).json({ url: `/api/uploads/${filename}` });
  });
  app.get("/api/uploads/:filename", requireAuth("view_workspace"), (req, res) => {
    const filename = String(req.params["filename"] || "");
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      res.status(400).json({ error: "Invalid filename" });
      return;
    }
    const uploadsDir = getUploadsDir();
    const resolved = path6.resolve(uploadsDir, filename);
    if (!resolved.startsWith(uploadsDir + path6.sep) || !fs5.existsSync(resolved)) {
      res.status(404).json({ error: "Image not found" });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.sendFile(resolved);
  });
  app.get("/api/posts", requireAuth("view_workspace"), async (req, res) => {
    const statusFilter = typeof req.query["status"] === "string" ? req.query["status"] : void 0;
    const db = await getDb();
    const rows = statusFilter ? await db.query(
      `SELECT p.*, sa.display_name as account_name
           FROM posts p
           LEFT JOIN social_accounts sa ON sa.id = p.account_id
           WHERE p.status = ?
           ORDER BY p.updated_at DESC`,
      [statusFilter]
    ) : await db.query(
      `SELECT p.*, sa.display_name as account_name
           FROM posts p
           LEFT JOIN social_accounts sa ON sa.id = p.account_id
           ORDER BY p.updated_at DESC`
    );
    res.json({ posts: rows.map(mapPostRow) });
  });
  app.post("/api/posts", requireAuth("create_post"), async (req, res) => {
    const content = String(req.body?.content || "").trim();
    if (!content) {
      res.status(400).json({ error: "Post content cannot be empty." });
      return;
    }
    const title = String(req.body?.title || "").trim();
    const hashtags = normalizeHashtags(Array.isArray(req.body?.hashtags) ? req.body.hashtags : []);
    const rawMediaUrls = Array.isArray(req.body?.mediaUrls) ? req.body.mediaUrls.map(String).filter(Boolean).slice(0, 20) : [];
    let mediaUrls;
    let articleUrl;
    let articleImageUrl;
    try {
      mediaUrls = rawMediaUrls.map((u) => u.startsWith("/api/uploads/") ? u : sanitizeSafeHttpUrl(u));
      articleUrl = sanitizeSafeHttpUrl(String(req.body?.articleUrl || ""));
      articleImageUrl = sanitizeSafeHttpUrl(String(req.body?.articleImageUrl || ""));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid URL" });
      return;
    }
    const articleId = typeof req.body?.articleId === "string" && req.body.articleId ? req.body.articleId : null;
    const articleTitle = String(req.body?.articleTitle || "").trim();
    const articleSummary = String(req.body?.articleSummary || "").trim();
    const accountId = typeof req.body?.accountId === "string" && req.body.accountId ? req.body.accountId : null;
    const aiGenerated = Boolean(req.body?.aiGenerated);
    const submitForApproval = Boolean(req.body?.submitForApproval);
    const db = await getDb();
    if (articleId) {
      const existing = await db.get(
        `SELECT id FROM posts WHERE article_id = ? AND status <> 'cancelled' LIMIT 1`,
        [articleId]
      );
      if (existing) {
        res.status(409).json({ error: "A post already exists for this News+ article.", existingPostId: existing.id });
        return;
      }
    }
    const settings = await loadAppSettings();
    const approvalRequired = settings.require_approval_for_all || aiGenerated && settings.require_approval_for_ai;
    const postId = crypto7.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const status = submitForApproval ? "pending_approval" : "draft";
    await db.run(
      `INSERT INTO posts (
         id, title, content, hashtags_json, media_urls_json, article_id,
         article_url, article_title, article_summary, article_image_url,
         account_id, platform, status, ai_generated, approval_required,
         idempotency_key, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'linkedin', ?, ?, ?, ?, ?, ?, ?)`,
      [
        postId,
        title,
        content,
        JSON.stringify(hashtags),
        JSON.stringify(mediaUrls),
        articleId,
        articleUrl,
        articleTitle,
        articleSummary,
        articleImageUrl,
        accountId,
        status,
        aiGenerated ? 1 : 0,
        approvalRequired ? 1 : 0,
        `post-${crypto7.randomUUID()}`,
        req.authUser.email,
        now,
        now
      ]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.created",
      resourceType: "post",
      resourceId: postId,
      details: `status=${status}`,
      ipAddress: getClientIp(req)
    });
    const created = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    res.status(201).json({ post: mapPostRow(created) });
  });
  app.patch("/api/posts/:id", requireAuth("edit_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const existing = await db.get("SELECT * FROM posts WHERE id = ?", [postId]);
    if (!existing) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const currentStatus = String(existing["status"]);
    if (currentStatus === "published" || currentStatus === "publishing") {
      res.status(400).json({ error: "Published posts cannot be edited." });
      return;
    }
    const nextContent = typeof req.body?.content === "string" ? req.body.content.trim() : String(existing["content"]);
    if (!nextContent) {
      res.status(400).json({ error: "Post content cannot be empty." });
      return;
    }
    const nextTitle = typeof req.body?.title === "string" ? req.body.title.trim() : String(existing["title"] || "");
    const nextHashtags = Array.isArray(req.body?.hashtags) ? normalizeHashtags(req.body.hashtags) : JSON.parse(String(existing["hashtags_json"] || "[]"));
    const rawNextMedia = Array.isArray(req.body?.mediaUrls) ? req.body.mediaUrls.map(String).filter(Boolean).slice(0, 20) : JSON.parse(String(existing["media_urls_json"] || "[]"));
    let nextMedia;
    let nextArticleUrl;
    try {
      nextMedia = rawNextMedia.map((u) => u.startsWith("/api/uploads/") ? u : sanitizeSafeHttpUrl(u));
      nextArticleUrl = typeof req.body?.articleUrl === "string" ? sanitizeSafeHttpUrl(req.body.articleUrl) : String(existing["article_url"] || "");
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid URL" });
      return;
    }
    const nextAccountId = req.body?.accountId !== void 0 ? req.body.accountId ? String(req.body.accountId) : null : existing["account_id"] ? String(existing["account_id"]) : null;
    const nextAi = typeof req.body?.aiGenerated === "boolean" ? req.body.aiGenerated : Boolean(existing["ai_generated"]);
    const contentChanged = nextContent !== String(existing["content"]) || JSON.stringify(nextHashtags) !== String(existing["hashtags_json"]) || JSON.stringify(nextMedia) !== String(existing["media_urls_json"]) || nextArticleUrl !== String(existing["article_url"] || "");
    const transition = resolvePostStatusAfterEdit(currentStatus, contentChanged);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.run(
      `UPDATE posts
       SET title = ?, content = ?, hashtags_json = ?, media_urls_json = ?, article_url = ?,
           account_id = ?, ai_generated = ?, status = ?,
           approved_by = ?, approved_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextTitle,
        nextContent,
        JSON.stringify(nextHashtags),
        JSON.stringify(nextMedia),
        nextArticleUrl,
        nextAccountId,
        nextAi ? 1 : 0,
        transition.status,
        transition.clearApproval ? null : existing["approved_by"] ?? null,
        transition.clearApproval ? null : existing["approved_at"] ?? null,
        now,
        postId
      ]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.updated",
      resourceType: "post",
      resourceId: postId,
      details: transition.clearApproval ? "Approval cleared after edit" : "Updated draft",
      ipAddress: getClientIp(req)
    });
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/submit", requireAuth("create_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    await db.run(
      `UPDATE posts SET status = 'pending_approval', updated_at = ? WHERE id = ? AND status IN ('draft', 'failed')`,
      [(/* @__PURE__ */ new Date()).toISOString(), postId]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.submitted_for_approval",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    res.json({ ok: true });
  });
  app.post("/api/posts/:id/approve", requireAuth("approve_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const post = await db.get(
      "SELECT status, scheduled_at FROM posts WHERE id = ?",
      [postId]
    );
    if (!post) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    if (post.status === "published" || post.status === "publishing") {
      res.status(400).json({ error: "Post is already published." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const nextStatus = post.scheduled_at ? "scheduled" : "approved";
    await db.run(
      `UPDATE posts SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`,
      [nextStatus, req.authUser.email, now, now, postId]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.approved",
      resourceType: "post",
      resourceId: postId,
      details: `Approved by ${req.authUser.email}`,
      ipAddress: getClientIp(req)
    });
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/reject", requireAuth("approve_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    await db.run(
      `UPDATE posts
       SET status = 'draft', approved_by = NULL, approved_at = NULL, scheduled_at = NULL, updated_at = ?
       WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [(/* @__PURE__ */ new Date()).toISOString(), postId]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.rejected",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    res.json({ ok: true });
  });
  app.post("/api/posts/:id/schedule", requireAuth("schedule_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const scheduledAtRaw = String(req.body?.scheduledAt || "").trim();
    const parsedDate = new Date(scheduledAtRaw);
    if (!scheduledAtRaw || Number.isNaN(parsedDate.getTime())) {
      res.status(400).json({ error: "Valid ISO schedule date/time is required." });
      return;
    }
    const db = await getDb();
    const post = await db.get("SELECT ai_generated, approval_required, approved_by, approved_at, status FROM posts WHERE id = ?", [
      postId
    ]);
    if (!post) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const settings = await loadAppSettings();
    const check = validateApprovalForPublish(
      {
        aiGenerated: Boolean(post.ai_generated),
        approvalRequired: Boolean(post.approval_required),
        approvedBy: post.approved_by,
        approvedAt: post.approved_at,
        status: post.status
      },
      settings
    );
    if (!check.ok) {
      res.status(400).json({ error: check.reason });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.run(
      `UPDATE posts SET status = 'scheduled', scheduled_at = ?, error_message = '', updated_at = ? WHERE id = ?`,
      [parsedDate.toISOString(), now, postId]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.scheduled",
      resourceType: "post",
      resourceId: postId,
      details: `Scheduled for ${parsedDate.toISOString()}`,
      ipAddress: getClientIp(req)
    });
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/cancel", requireAuth("schedule_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    await db.run(
      `UPDATE posts SET status = 'cancelled', scheduled_at = NULL, updated_at = ? WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [(/* @__PURE__ */ new Date()).toISOString(), postId]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.cancelled",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    res.json({ ok: true });
  });
  app.post("/api/posts/:id/publish", requireAuth("publish_post"), async (req, res) => {
    const limit = checkRateLimit(`publish:${req.authUser.id}`, 20, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Publish rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const postId = String(req.params["id"] || "");
    const result = await executePublishPost(postId, {
      id: req.authUser.id,
      email: req.authUser.email
    });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });
  app.delete("/api/posts/:id", requireAuth("delete_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const resDel = await db.run(
      `DELETE FROM posts WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [postId]
    );
    if (resDel.changes === 0) {
      res.status(400).json({ error: "Cannot delete published posts or post not found." });
      return;
    }
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.deleted",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    res.json({ ok: true });
  });
  app.get("/api/history", requireAuth("view_workspace"), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      "SELECT * FROM publishing_history ORDER BY published_at DESC LIMIT 200"
    );
    res.json({
      history: rows.map((r) => ({
        id: String(r["id"]),
        postId: String(r["post_id"]),
        accountId: r["account_id"] ? String(r["account_id"]) : null,
        platform: String(r["platform"]),
        accountName: String(r["account_name"] || ""),
        postContent: String(r["post_content"] || ""),
        articleUrl: String(r["article_url"] || ""),
        articleTitle: String(r["article_title"] || ""),
        status: String(r["status"]),
        platformPostId: String(r["platform_post_id"] || ""),
        errorDetails: String(r["error_details"] || ""),
        approvedBy: String(r["approved_by"] || ""),
        publishedAt: String(r["published_at"] || ""),
        createdAt: String(r["created_at"] || "")
      }))
    });
  });
  app.get("/api/audit-logs", requireAuth("view_audit_logs"), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      "SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200"
    );
    res.json({
      logs: rows.map((r) => ({
        id: String(r["id"]),
        actorId: String(r["actor_id"] || ""),
        actorEmail: String(r["actor_email"] || ""),
        action: String(r["action"]),
        resourceType: String(r["resource_type"] || ""),
        resourceId: String(r["resource_id"] || ""),
        details: String(r["details"] || ""),
        ipAddress: String(r["ip_address"] || ""),
        createdAt: String(r["created_at"] || "")
      }))
    });
  });
  app.get("/api/settings", requireAuth("view_workspace"), async (_req, res) => {
    const settings = await loadAppSettings();
    res.json({ settings });
  });
  app.put("/api/settings", requireAuth("manage_settings"), async (req, res) => {
    const body = req.body;
    const db = await getDb();
    const pairs = [];
    if (typeof body.require_approval_for_all === "boolean") {
      pairs.push(["require_approval_for_all", String(body.require_approval_for_all)]);
    }
    if (typeof body.require_approval_for_ai === "boolean") {
      pairs.push(["require_approval_for_ai", String(body.require_approval_for_ai)]);
    }
    if (typeof body.auto_fetch_newsplus === "boolean") {
      pairs.push(["auto_fetch_newsplus", String(body.auto_fetch_newsplus)]);
    }
    if (typeof body.auto_draft_top_articles === "boolean") {
      pairs.push(["auto_draft_top_articles", String(body.auto_draft_top_articles)]);
    }
    if (typeof body.target_linkedin_profile_url === "string" && body.target_linkedin_profile_url.trim()) {
      try {
        pairs.push(["target_linkedin_profile_url", sanitizeSafeHttpUrl(body.target_linkedin_profile_url)]);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Invalid profile URL" });
        return;
      }
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    for (const [key, value] of pairs) {
      const existing = await db.get("SELECT key FROM app_settings WHERE key = ?", [key]);
      if (existing) {
        await db.run("UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?", [value, now, key]);
      } else {
        await db.run("INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)", [key, value, now]);
      }
    }
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "settings.updated",
      resourceType: "app_settings",
      details: pairs.map(([k, v]) => `${k}=${v}`).join(", "),
      ipAddress: getClientIp(req)
    });
    const settings = await loadAppSettings();
    res.json({ settings });
  });
  app.get("/api/admin/settings", requireAuth("manage_settings"), async (_req, res) => {
    try {
      const payload = await getAdminSettingsPayload();
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load admin settings" });
    }
  });
  app.post(
    "/api/admin/settings/sqlite/inspect",
    requireAuth("manage_settings"),
    (req, res) => {
      const targetPath = String(req.body?.path || "");
      const inspection = inspectSqliteTargetPath(targetPath);
      res.json({ inspection });
    }
  );
  app.post(
    "/api/admin/settings/bulk",
    requireAuth("manage_settings"),
    async (req, res) => {
      const updates = req.body?.updates && typeof req.body.updates === "object" ? req.body.updates : {};
      try {
        const result = await bulkUpdateSafeAdminSettings(
          updates,
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        const payload = await getAdminSettingsPayload();
        res.json({ ...result, ...payload });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Bulk update failed" });
      }
    }
  );
  app.put(
    "/api/admin/settings/:key",
    requireAuth("manage_settings"),
    async (req, res) => {
      const key = String(req.params["key"] || "");
      if (!isValidAdminSettingKey(key)) {
        res.status(400).json({ error: `Invalid admin setting key: ${key}` });
        return;
      }
      try {
        const result = await updateAdminSetting(
          key,
          {
            value: typeof req.body?.value === "string" ? req.body.value : void 0,
            generate: Boolean(req.body?.generate),
            confirmSwitch: Boolean(req.body?.confirmSwitch)
          },
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        if (result.sessionRotated) {
          const freshToken = await createSessionForUser(req.authUser.id);
          res.cookie(SESSION_COOKIE_NAME, freshToken, {
            ...BASE_COOKIE_OPTIONS,
            maxAge: SESSION_DURATION_MS
          });
        }
        const payload = await getAdminSettingsPayload();
        res.json({
          setting: result.setting,
          message: result.message,
          sessionRotated: Boolean(result.sessionRotated),
          pendingRestart: Boolean(result.pendingRestart),
          ...payload
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update setting" });
      }
    }
  );
  app.post(
    "/api/admin/settings/:key/reset",
    requireAuth("manage_settings"),
    async (req, res) => {
      const key = String(req.params["key"] || "");
      if (!isValidAdminSettingKey(key)) {
        res.status(400).json({ error: `Invalid admin setting key: ${key}` });
        return;
      }
      try {
        const result = await resetAdminSetting(
          key,
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        const payload = await getAdminSettingsPayload();
        res.json({
          setting: result.setting,
          message: result.message,
          ...payload
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to reset setting" });
      }
    }
  );
  app.post(
    "/api/admin/test/linkedin",
    requireAuth("manage_settings"),
    async (req, res) => {
      const limit = checkRateLimit(`test-li:${req.authUser.id}`, 20, 6e4);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const diagnostic = await testLinkedInConnection(
        { id: req.authUser.id, email: req.authUser.email },
        getClientIp(req)
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    }
  );
  app.post(
    "/api/admin/test/gemini",
    requireAuth("manage_settings"),
    async (req, res) => {
      const limit = checkRateLimit(`test-gem:${req.authUser.id}`, 15, 6e4);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const overrideApiKey = typeof req.body?.apiKey === "string" && req.body.apiKey.trim() ? req.body.apiKey.trim() : void 0;
      const diagnostic = await testGeminiConnection(
        { id: req.authUser.id, email: req.authUser.email },
        overrideApiKey,
        getClientIp(req)
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    }
  );
  app.post(
    "/api/admin/test/newsplus",
    requireAuth("manage_settings"),
    async (req, res) => {
      const limit = checkRateLimit(`test-np:${req.authUser.id}`, 20, 6e4);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const overrideBaseUrl = typeof req.body?.baseUrl === "string" && req.body.baseUrl.trim() ? req.body.baseUrl.trim() : void 0;
      const diagnostic = await testNewsPlusConnection(
        { id: req.authUser.id, email: req.authUser.email },
        overrideBaseUrl,
        getClientIp(req)
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    }
  );
  return app;
}
async function startServer() {
  const app = await createApp();
  startBackgroundWorker();
  const port = Number(process.env["PORT"] || 3e3);
  if (process.env["NODE_ENV"] !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path6.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path6.join(distPath, "index.html"));
    });
  }
  app.listen(port, "0.0.0.0", () => {
    console.log(`News+ Social Publisher listening on http://0.0.0.0:${port}`);
  });
}
var isTestRunner = process.env["NEWSPLUS_NO_AUTOSTART"] === "1" || Boolean(process.env["NODE_TEST_CONTEXT"]) || process.argv.some((arg) => arg === "--test" || arg.endsWith(".test.ts"));
if (!isTestRunner) {
  startServer().catch((err) => {
    console.error("Fatal server startup error:", err);
    process.exit(1);
  });
}
export {
  createApp
};
