// server/migrate.ts
import "dotenv/config";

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

// server/migrate.ts
async function main() {
  const db = await getDb();
  console.log(`Migrations verified and applied successfully using ${db.dialect} dialect.`);
  await db.close();
}
main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
