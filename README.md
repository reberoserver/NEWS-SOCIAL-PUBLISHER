# News+ Social Publisher — cPanel Production Release Guide

**Owner:** Rebero Incorporated Tech Ltd  
**Target Domain:** `https://publisher.newsplus.ink`  
**Runtime:** Node.js 22.x (ESM)  
**Supported Platforms:** LinkedIn, Facebook Pages, Instagram, YouTube, TikTok  

---

## 1. Release Package Contents
- `dist/` — Compiled Vite React SPA frontend
- `dist-server/` — Bundled Express server (`server.js`), durable worker (`server/worker.js`), and migration runner (`server/migrate.js`)
- `migrations/postgres/` & `migrations/sqlite/` — Transactional SQL schema migrations `001` through `007`
- `package.json`, `.env.example`, `DEPLOYMENT.md`, `RELEASE_MANIFEST.json`, `README.md`

*(Excluded intentionally: `.env`, `node_modules/`, `.git/`, `data/`, SQLite `.db` files, OAuth tokens, and API secrets.)*

---

## 2. Exact cPanel Replacement & Restart Instructions

1. **Back up the database and current application files first:**
   ```bash
   cd /home/<cpanel_user>/newsplus-social-publisher

   # Backup current built release
   tar -czf "../newsplus-backup-$(date +%Y%m%d-%H%M%S).tar.gz" dist dist-server migrations package.json

   # Backup PostgreSQL (production)
   pg_dump "$DATABASE_URL" --format=custom --file="../newsplus-pg-$(date +%Y%m%d-%H%M%S).dump"
   ```
2. **Stop the Node.js application in cPanel → Setup Node.js App.**
3. **Upload and extract the new release ZIP** into `/home/<cpanel_user>/newsplus-social-publisher`, replacing `dist/`, `dist-server/`, `migrations/`, and `package.json` while keeping your existing production `.env` and `data/uploads/` untouched.
4. **Install production dependencies:**
   ```bash
   cd /home/<cpanel_user>/newsplus-social-publisher
   npm install --omit=dev
   ```
5. **Run database migrations (`001` through `007`):**
   ```bash
   NODE_ENV=production node dist-server/server/migrate.js
   ```
   > **Fail-Closed Guarantee:** When `DATABASE_URL` is set, PostgreSQL is mandatory. If connection or migration fails, the process closes any partial pool, logs a redacted `[DATABASE-FATAL]` error, and exits non-zero without falling back to SQLite.
6. **Start / Restart the Node.js application** in cPanel **Setup Node.js App** (startup file: `dist-server/server.js`) and confirm the 1-minute cron worker points to:
   ```bash
   * * * * * cd /home/<cpanel_user>/newsplus-social-publisher && NODE_ENV=production /opt/alt/alt-nodejs22/root/usr/bin/node dist-server/server/worker.js --once >> /home/<cpanel_user>/logs/publisher-worker.log 2>&1
   ```
7. **Verify application health:**
   ```bash
   curl -sf https://publisher.newsplus.ink/api/health
   ```

---

## 3. Rollback Procedure
If health checks or smoke tests fail after an upgrade:
1. **Stop** the Node.js application in cPanel **Setup Node.js App**.
2. **Restore the previous application files:**
   ```bash
   cd /home/<cpanel_user>/newsplus-social-publisher
   tar -xzf ../newsplus-backup-<timestamp>.tar.gz
   npm install --omit=dev
   ```
3. **Restore the pre-upgrade database backup (only if schema/data changed):**
   ```bash
   pg_restore --clean --if-exists --dbname="$DATABASE_URL" ../newsplus-pg-<timestamp>.dump
   ```
4. **Start** the Node.js application in cPanel and re-verify `https://publisher.newsplus.ink/api/health`.
