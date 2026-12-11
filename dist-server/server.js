// server.ts
import "dotenv/config";
import crypto5 from "node:crypto";
import fs3 from "node:fs";
import path3 from "node:path";
import cookieParser from "cookie-parser";
import express from "express";

// server/ai.ts
import { GoogleGenAI, Type } from "@google/genai";
var MODEL_NAME = "gemini-4-hydrogen";
function getAiClient() {
  const apiKey = process.env["GEMINI_API_KEY"]?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets or .env to use AI Content Studio."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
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
    model: MODEL_NAME,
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
    model: MODEL_NAME,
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
    model: MODEL_NAME,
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

// server/oauthHelpers.ts
import crypto2 from "node:crypto";

// server/db.ts
import fs from "node:fs";
import path from "node:path";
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
    this.db = db;
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  }
  static async open(filePath) {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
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
  async query(sql, params = []) {
    const stmt = this.db.prepare(sql);
    return stmt.all(...normalizeSqlValues(params));
  }
  async get(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeSqlValues(params));
    return row;
  }
  async run(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...normalizeSqlValues(params));
    return { changes: Number(res.changes ?? 0) };
  }
  async exec(sql) {
    this.db.exec(sql);
  }
  async close() {
    this.db.close();
  }
};
var PostgresDbClient = class {
  constructor(connectionString) {
    this.dialect = "postgres";
    this.pool = new Pool({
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
  async close() {
    await this.pool.end();
  }
};
var globalDb = globalThis;
async function runMigrations(db) {
  const dir = path.resolve(
    process.cwd(),
    "migrations",
    db.dialect === "postgres" ? "postgres" : "sqlite"
  );
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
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
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    await db.exec("BEGIN");
    try {
      await db.exec(sql);
      await db.run("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
      await db.exec("COMMIT");
    } catch (err) {
      await db.exec("ROLLBACK").catch(() => {
      });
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
    const client = pgUrl ? new PostgresDbClient(pgUrl) : await SqliteDbClient.open(
      path.resolve(process.cwd(), process.env["SQLITE_PATH"] || "./data/newsplus_publisher.db")
    );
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
}

// server/security.ts
import crypto from "node:crypto";
var globalSec = globalThis;
function getSessionSecret() {
  const configured = process.env["SESSION_SECRET"]?.trim();
  if (configured && configured.length >= 16) return configured;
  if (!globalSec.__ephemeralSessionSecret) {
    globalSec.__ephemeralSessionSecret = crypto.randomBytes(32).toString("hex");
  }
  return globalSec.__ephemeralSessionSecret;
}
function getEncryptionKey() {
  const raw = process.env["TOKEN_ENCRYPTION_KEY"]?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, "hex");
    }
    const b64 = Buffer.from(raw, "base64");
    if (b64.length === 32) return b64;
    return crypto.createHash("sha256").update(raw, "utf8").digest();
  }
  if (!globalSec.__ephemeralEncKey) {
    globalSec.__ephemeralEncKey = crypto.scryptSync(
      getSessionSecret(),
      "newsplus-social-publisher-token-salt",
      32
    );
  }
  return globalSec.__ephemeralEncKey;
}
function encryptSecret(plaintext) {
  if (!plaintext) return "";
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}
function decryptSecret(ciphertext) {
  if (!ciphertext) return "";
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted token format");
  }
  const key = getEncryptionKey();
  const iv = Buffer.from(parts[1], "base64");
  const authTag = Buffer.from(parts[2], "base64");
  const data = Buffer.from(parts[3], "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString("utf8");
}
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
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
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  const expected = Buffer.from(hexHash, "hex");
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}
function hashToken(token) {
  return crypto.createHmac("sha256", getSessionSecret()).update(token, "utf8").digest("hex");
}
function getAppUrl() {
  const raw = process.env["APP_URL"]?.trim();
  if (raw && raw !== "MY_APP_URL") {
    return raw.replace(/\/+$/, "");
  }
  return `http://localhost:${process.env["PORT"] || "3000"}`;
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
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}
async function recordAuditLog(entry) {
  try {
    const db = await getDb();
    await db.run(
      `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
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
  return crypto2.createHash("sha256").update(value, "utf8").digest("hex");
}
async function createOAuthState(userId) {
  const db = await getDb();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
  const state = crypto2.randomBytes(32).toString("hex");
  const nonce = crypto2.randomBytes(32).toString("hex");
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
  const entry = await db.get("SELECT user_id, nonce_hash, expires_at FROM oauth_states WHERE state_hash = ?", [stateHash]);
  if (!entry) return { valid: false };
  const delRes = await db.run("DELETE FROM oauth_states WHERE state_hash = ?", [stateHash]);
  if (delRes.changes !== 1) return { valid: false };
  if (new Date(entry.expires_at).getTime() <= Date.now()) {
    return { valid: false };
  }
  const expectedBuf = Buffer.from(entry.nonce_hash, "utf8");
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), "utf8");
  const matched = expectedBuf.length === actualBuf.length && crypto2.timingSafeEqual(expectedBuf, actualBuf);
  if (!matched) return { valid: false };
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
  const check = validateLinkedInApiVersion(process.env["LINKEDIN_API_VERSION"]);
  return check.valid ? check.version : DEFAULT_LINKEDIN_API_VERSION;
}
function isLinkedInConfigured() {
  return Boolean(
    process.env["LINKEDIN_CLIENT_ID"]?.trim() && process.env["LINKEDIN_CLIENT_SECRET"]?.trim()
  );
}
function buildLinkedInAuthorizeUrl(state) {
  const clientId = process.env["LINKEDIN_CLIENT_ID"]?.trim();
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
  const clientId = process.env["LINKEDIN_CLIENT_ID"]?.trim() || "";
  const clientSecret = process.env["LINKEDIN_CLIENT_SECRET"]?.trim() || "";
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
  const clientId = process.env["LINKEDIN_CLIENT_ID"]?.trim() || "";
  const clientSecret = process.env["LINKEDIN_CLIENT_SECRET"]?.trim() || "";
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
    body: JSON.stringify(body)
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
function isPlaceholder(val, placeholders) {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || placeholders.includes(trimmed);
}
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
  const geminiKey = process.env["GEMINI_API_KEY"];
  const geminiConfigured = !isPlaceholder(geminiKey, ["MY_GEMINI_API_KEY"]);
  const appUrlRaw = process.env["APP_URL"]?.trim();
  const appUrlConfigured = !isPlaceholder(appUrlRaw, ["MY_APP_URL"]);
  const appUrlValid = appUrlConfigured && isValidHttpUrl(appUrlRaw);
  if (isProd && (!appUrlValid || !appUrlRaw?.startsWith("https://"))) {
    warnings.push("APP_URL should be set to your final https:// domain (e.g. https://publisher.newsplus.ink).");
  }
  const liClientId = process.env["LINKEDIN_CLIENT_ID"]?.trim();
  const liClientSecret = process.env["LINKEDIN_CLIENT_SECRET"]?.trim();
  const linkedinConfigured = Boolean(liClientId && liClientSecret);
  if (!linkedinConfigured) {
    warnings.push("LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are required to connect LinkedIn OAuth.");
  }
  const liVersionCheck = validateLinkedInApiVersion(process.env["LINKEDIN_API_VERSION"]);
  const liVersion = liVersionCheck.version;
  const liVersionValid = liVersionCheck.valid;
  if (!liVersionValid) {
    warnings.push(`LINKEDIN_API_VERSION issue: ${liVersionCheck.note}`);
  } else if (!liVersionCheck.documented) {
    warnings.push(`LINKEDIN_API_VERSION ${liVersion} is not in the verified documented list (202512\u2013202611); verify in LinkedIn Developer docs.`);
  }
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  const sqlitePath = process.env["SQLITE_PATH"]?.trim() || "./data/newsplus_publisher.db";
  const databaseDialect = dbUrl ? "postgres" : "sqlite";
  const dbUrlValid = dbUrl ? /^postgres(ql)?:\/\/.+/i.test(dbUrl) : true;
  if (dbUrl && !dbUrlValid) {
    warnings.push("DATABASE_URL must be a valid postgres:// or postgresql:// connection URI.");
  }
  const sessionSecret = process.env["SESSION_SECRET"]?.trim();
  const sessionSecretValid = Boolean(sessionSecret && sessionSecret.length >= 32);
  if (isProd && !sessionSecretValid) {
    warnings.push("SESSION_SECRET should be a 32+ character random secret in production so sessions survive restarts.");
  }
  const encKey = process.env["TOKEN_ENCRYPTION_KEY"]?.trim();
  const encKeyValid = Boolean(
    encKey && (/^[0-9a-fA-F]{64}$/.test(encKey) || Buffer.from(encKey, "base64").length === 32)
  );
  if (isProd && !encKeyValid) {
    warnings.push("TOKEN_ENCRYPTION_KEY should be a fixed 32-byte hex (64 chars) or base64 key in production so OAuth tokens remain decryptable across restarts and cron jobs.");
  }
  const newsplusBase = (process.env["NEWSPLUS_API_BASE"]?.trim() || "https://newsplus.ink").replace(/\/+$/, "");
  const newsplusValid = isValidHttpUrl(newsplusBase);
  if (!newsplusValid) {
    warnings.push("NEWSPLUS_API_BASE must be a valid HTTP/HTTPS URL.");
  }
  const adminEmail = process.env["ADMIN_EMAIL"]?.trim() || "reberoedu@gmail.com";
  const adminPasscode = process.env["ADMIN_PASSCODE"]?.trim();
  const checks = [
    {
      key: "APP_URL",
      requiredFor: "OAuth callbacks & origin verification",
      configured: appUrlConfigured,
      valid: !appUrlConfigured || appUrlValid,
      note: appUrlConfigured ? appUrlValid ? "Configured" : "Invalid URL format" : "Using local runtime fallback"
    },
    {
      key: "LINKEDIN_CLIENT_ID",
      requiredFor: "LinkedIn OAuth 2.0 client",
      configured: Boolean(liClientId),
      valid: Boolean(liClientId),
      note: liClientId ? "Configured" : "Pending LinkedIn Developer App ID"
    },
    {
      key: "LINKEDIN_CLIENT_SECRET",
      requiredFor: "LinkedIn OAuth token exchange",
      configured: Boolean(liClientSecret),
      valid: Boolean(liClientSecret),
      note: liClientSecret ? "Configured (hidden)" : "Pending LinkedIn Developer App Secret"
    },
    {
      key: "LINKEDIN_API_VERSION",
      requiredFor: "Versioned /rest/posts header",
      configured: true,
      valid: liVersionValid,
      note: liVersionCheck.note
    },
    {
      key: databaseDialect === "postgres" ? "DATABASE_URL" : "SQLITE_PATH",
      requiredFor: "Primary persistent datastore",
      configured: true,
      valid: dbUrlValid,
      note: databaseDialect === "postgres" ? "PostgreSQL configured" : `SQLite (${sqlitePath})`
    },
    {
      key: "SESSION_SECRET",
      requiredFor: "Cookie & token HMAC signing",
      configured: Boolean(sessionSecret),
      valid: !isProd || sessionSecretValid,
      note: sessionSecret ? sessionSecretValid ? "Configured (32+ chars)" : "Configured (short \u2014 recommend 32+ chars)" : isProd ? "Missing in production (ephemeral fallback)" : "Dev ephemeral fallback active"
    },
    {
      key: "TOKEN_ENCRYPTION_KEY",
      requiredFor: "AES-256-GCM OAuth token encryption",
      configured: Boolean(encKey),
      valid: !isProd || encKeyValid,
      note: encKey ? encKeyValid ? "Configured (32-byte key)" : "Configured (derived key \u2014 recommend 64-char hex)" : isProd ? "Missing in production" : "Dev fallback active"
    },
    {
      key: "GEMINI_API_KEY",
      requiredFor: "AI Content Studio & article drafting",
      configured: geminiConfigured,
      valid: true,
      note: geminiConfigured ? "Configured" : "Unconfigured (manual studio remains available)"
    },
    {
      key: "NEWSPLUS_API_BASE",
      requiredFor: "News+ article feed sync",
      configured: true,
      valid: newsplusValid,
      note: newsplusBase
    },
    {
      key: "ADMIN_EMAIL / ADMIN_PASSCODE",
      requiredFor: "Administrator identity & optional boot passcode",
      configured: Boolean(adminEmail),
      valid: true,
      note: adminPasscode ? `${adminEmail} (env passcode active)` : `${adminEmail} (DB claim auth)`
    }
  ];
  const readyForProduction = linkedinConfigured && dbUrlValid && liVersionValid && newsplusValid && (!isProd || sessionSecretValid && encKeyValid && appUrlValid);
  return {
    readyForProduction,
    nodeVersion: process.version,
    databaseDialect,
    linkedinConfigured,
    geminiConfigured,
    appUrl: appUrlConfigured ? appUrlRaw : `http://localhost:${process.env["PORT"] || "3000"}`,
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
import crypto3 from "node:crypto";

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
  return (process.env["NEWSPLUS_API_BASE"]?.trim() || "https://newsplus.ink").replace(/\/+$/, "");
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
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";
var UPLOADS_DIR = path2.resolve(process.cwd(), "data", "uploads");
var DEFAULT_PUBLISH_LEASE_MS = 12e4;
var PUBLISH_HEARTBEAT_INTERVAL_MS = 3e4;
function getUploadsDir() {
  if (!fs2.existsSync(UPLOADS_DIR)) {
    fs2.mkdirSync(UPLOADS_DIR, { recursive: true });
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
  const resolved = path2.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path2.sep) || !fs2.existsSync(resolved)) {
    return null;
  }
  const buffer = fs2.readFileSync(resolved);
  const ext = path2.extname(filename).toLowerCase();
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
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.run(
      `UPDATE posts
       SET status = 'published', account_id = ?, published_at = ?, platform_post_id = ?,
           error_message = '', publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND publish_lock_token = ?`,
      [account.id, now, result.platformPostId, now, post.id, lockToken]
    );
    await db.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, error_details,
         approved_by, published_at, created_at
       ) VALUES (?, ?, ?, 'linkedin', ?, ?, ?, ?, 'published', ?, '', ?, ?, ?)`,
      [
        crypto4.randomUUID(),
        post.id,
        account.id,
        account.display_name,
        commentary,
        post.article_url || "",
        post.article_title || "",
        result.platformPostId,
        post.approved_by || actor.email,
        now,
        now
      ]
    );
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
    const message = err instanceof Error ? err.message : "Unknown LinkedIn publishing error";
    if (err instanceof LinkedInApiError && err.isTokenExpired) {
      await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
        (/* @__PURE__ */ new Date()).toISOString(),
        account.id
      ]);
    }
    await markPublishFailure(db, post, account, actor, lockToken, message);
    return { ok: false, postId: post.id, error: message };
  } finally {
    clearInterval(heartbeatTimer);
  }
}
async function markPublishFailure(db, post, account, actor, lockToken, errorMessage) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `UPDATE posts
     SET status = 'failed', error_message = ?, retry_count = ?,
         publish_lock_token = '', publish_lock_owner = '',
         publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
     WHERE id = ? AND publish_lock_token = ?`,
    [errorMessage, Number(post.retry_count || 0) + 1, now, post.id, lockToken]
  );
  await db.run(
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
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "post.publish_failed",
    resourceType: "post",
    resourceId: post.id,
    details: errorMessage
  });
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
                useAi: Boolean(process.env["GEMINI_API_KEY"] && process.env["GEMINI_API_KEY"] !== "MY_GEMINI_API_KEY")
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
  const rawToken = crypto5.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  await db.run(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
    [crypto5.randomUUID(), userId, hashToken(rawToken), expiresAt]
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
async function startServer() {
  await getDb();
  logStartupConfigWarnings();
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
    const envPasscodeSet = Boolean(process.env["ADMIN_PASSCODE"]?.trim());
    const user = await resolveSessionUser(req);
    res.json({
      needsSetup: userCount === 0 && !envPasscodeSet,
      envPasscodeConfigured: envPasscodeSet,
      authenticated: Boolean(user),
      user,
      defaultAdminEmail: process.env["ADMIN_EMAIL"]?.trim() || "reberoedu@gmail.com"
    });
  });
  app.post("/api/auth/setup", async (req, res) => {
    const limit = checkRateLimit(`setup:${getClientIp(req)}`, 10, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: "Too many setup attempts. Try again shortly." });
      return;
    }
    if (process.env["ADMIN_PASSCODE"]?.trim()) {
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
    const userId = crypto5.randomUUID();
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
    const envPasscode = process.env["ADMIN_PASSCODE"]?.trim();
    const envAdminEmail = (process.env["ADMIN_EMAIL"]?.trim() || "reberoedu@gmail.com").toLowerCase();
    let user = await db.get("SELECT * FROM users WHERE LOWER(email) = ?", [email]);
    if (envPasscode && email === envAdminEmail && timingSafeEqualStrings(password, envPasscode)) {
      if (!user) {
        const adminId = crypto5.randomUUID();
        const pwHash = await hashPassword(password);
        await db.run(
          `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'Julius Musoni', 'admin', ?, 1)`,
          [adminId, email, pwHash]
        );
        user = await db.get("SELECT * FROM users WHERE id = ?", [adminId]);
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
    const id = crypto5.randomUUID();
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
        accountId = crypto5.randomUUID();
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
    const filename = `${crypto5.randomUUID()}${ext}`;
    const uploadsDir = getUploadsDir();
    const targetPath = path3.resolve(uploadsDir, filename);
    if (!targetPath.startsWith(uploadsDir + path3.sep)) {
      res.status(400).json({ error: "Invalid upload path." });
      return;
    }
    fs3.writeFileSync(targetPath, buffer);
    res.status(201).json({ url: `/api/uploads/${filename}` });
  });
  app.get("/api/uploads/:filename", requireAuth("view_workspace"), (req, res) => {
    const filename = String(req.params["filename"] || "");
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      res.status(400).json({ error: "Invalid filename" });
      return;
    }
    const uploadsDir = getUploadsDir();
    const resolved = path3.resolve(uploadsDir, filename);
    if (!resolved.startsWith(uploadsDir + path3.sep) || !fs3.existsSync(resolved)) {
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
    const postId = crypto5.randomUUID();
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
        `post-${crypto5.randomUUID()}`,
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
  startBackgroundWorker();
  const port = Number(process.env["PORT"] || 3e3);
  if (process.env["NODE_ENV"] !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path3.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path3.join(distPath, "index.html"));
    });
  }
  app.listen(port, "0.0.0.0", () => {
    console.log(`News+ Social Publisher listening on http://0.0.0.0:${port}`);
  });
}
startServer().catch((err) => {
  console.error("Fatal server startup error:", err);
  process.exit(1);
});
