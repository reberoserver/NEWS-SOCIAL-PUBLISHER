# News+ Social Publisher — cPanel Production Release Guide

**Owner:** Rebero Incorporated Tech Ltd  
**Target Domain:** `https://publisher.newsplus.ink`  
**Production app directory:** `/home/newsycpt/news-social-publisher`  
**Runtime:** Node.js 22.x (ESM)  
**Startup file:** `dist-server/server.js`  
**Supported Platforms:** LinkedIn, Facebook Pages, Instagram, YouTube, TikTok

---

## 1. Release Package Contents
- `dist/` — Compiled Vite React SPA frontend
- `dist-server/` — Bundled Express server (`server.js`), durable worker (`server/worker.js`), and migration runner (`server/migrate.js`)
- `migrations/postgres/` & `migrations/sqlite/` — Transactional SQL schema migrations
- `package.json` and `package-lock.json` — Application dependencies and reproducible npm dependency lock
- `.env.example`, `DEPLOYMENT.md`, `RELEASE_MANIFEST.json`, `README.md`

*(Excluded intentionally: production `.env`, `node_modules/`, `.git/`, `data/`, SQLite `.db` files, OAuth tokens, and API secrets.)*

---

## 2. cPanel Replacement & Restart Instructions

> **Do not deploy this release until its pull request has been reviewed and the exact release artifact has passed `npm ci`, tests, lint, build, and release-package integrity checks.** Do not run these steps against production as a test.

1. **Back up the current application files and PostgreSQL database first:**
   ```bash
   cd /home/newsycpt/news-social-publisher
   tar -czf "/home/newsycpt/backups/news-social-publisher-$(date +%Y%m%d-%H%M%S).tar.gz" dist dist-server migrations package.json package-lock.json
   pg_dump "$DATABASE_URL" --format=custom --file="/home/newsycpt/backups/news-social-publisher-db-$(date +%Y%m%d-%H%M%S).dump"
   ```
   Confirm both backup files exist and are non-empty before continuing.

2. **Stop the Node.js application** in cPanel → Setup Node.js App.

3. **Upload and extract the approved release ZIP** into `/home/newsycpt/news-social-publisher`. Replace only the release-owned files and directories (`dist/`, `dist-server/`, `migrations/`, `package.json`, `package-lock.json`, and release documentation). Keep the existing production `.env`, `data/uploads/`, and any user data untouched.

4. **Install the locked production dependencies:**
   ```bash
   export PATH=/opt/alt/alt-nodejs22/root/usr/bin:$PATH
   cd /home/newsycpt/news-social-publisher
   npm ci --omit=dev
   ```

5. **Database migrations:** Do not rerun migrations merely because application files are being replaced. First inspect the release notes and migration ledger. Run the migration command only when the approved release explicitly contains unapplied migrations and after confirming a fresh PostgreSQL backup:
   ```bash
   NODE_ENV=production /opt/alt/alt-nodejs22/root/usr/bin/node dist-server/server/migrate.js
   ```
   When `DATABASE_URL` is configured, PostgreSQL is mandatory. A connection or migration failure must stop the process without silently falling back to SQLite.

6. **Start / restart the Node.js application** in cPanel → Setup Node.js App. Confirm the configured application root is `news-social-publisher`, the domain is `publisher.newsplus.ink`, Node.js is 22.x, and the startup file is `dist-server/server.js`. Do not change the existing worker cron configuration as part of a routine application release unless the approved release specifically requires it.

7. **Verify application health and perform the approved smoke tests:**
   ```bash
   curl -sf https://publisher.newsplus.ink/api/health
   ```
   Also verify admin login, News+ feed loading, and the existing connected LinkedIn account without reconnecting OAuth or exposing tokens. If any check fails, stop and roll back.

---

## 3. Rollback Procedure
If health checks or smoke tests fail after an upgrade:

1. **Stop** the Node.js application in cPanel → Setup Node.js App.
2. **Restore the previous application files** from the exact backup created before deployment. Preserve the current production `.env` and user uploads unless the incident specifically requires their restoration.
3. Restore the PostgreSQL backup only if the approved deployment changed the schema/data and the rollback plan requires it. Database restoration is destructive; verify the target and backup before running `pg_restore`.
4. **Start** the Node.js application and re-verify `https://publisher.newsplus.ink/api/health`, admin login, feed loading, and the existing LinkedIn connection.

**Production safety:** Never use production credentials or live OAuth tokens in local tests. Never deploy an unreviewed branch or a release whose artifact hash has not been recorded and verified.

## Autonomous 24/7 Publishing & Phase 2 Housekeeping

- **24/7 Autonomous Schedule:** Uses `Africa/Kigali` time with 72 slots per day (every 20 minutes across 24 hours), configurable target accounts, automatic approval audit trails, and >=30% rolling 24h Rwanda coverage enforcement.
- **Deterministic Editorial Pipeline:** Headlines, summaries, and platform hashtags are generated locally from verified News+ source metadata and rule-based editorial templates with zero external AI SDK dependencies.
- **Daily Housekeeping:** Runs once daily at `03:00` `Africa/Kigali` (and on demand via Admin System Health) using `daily_housekeeping` locks to archive aged/duplicate unapproved drafts toward ~100 active drafts, purge expired sessions/OAuth states, clean unused local uploads, and execute safe `VACUUM (ANALYZE)` / `ANALYZE` maintenance without deleting published posts, schedules, history, audit logs, or OAuth tokens.

