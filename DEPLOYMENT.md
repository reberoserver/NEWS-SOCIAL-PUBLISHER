# News+ Social Publisher — Deployment & Multi-Platform Setup Guide

**Owner:** Rebero Incorporated Tech Ltd  
**Target Production URL:** https://publisher.newsplus.ink  
**Timezone:** Africa/Kigali (CAT, UTC+2)

---

## 1. Official Platform API & App Review Requirements

### A. LinkedIn (`linkedin`)
1. Sign in to the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps) and click **Create app**.
2. Open the **Products** tab and enable:
   - **Sign In with LinkedIn using OpenID Connect** (`openid`, `profile`, `email`)
   - **Share on LinkedIn** (`w_member_social` for personal feed text, article shares, images, `multiImage`, and video uploads)
   *(Company Pages require approved **Community Management API** `w_organization_social`.)*
3. Register Authorized Redirect URL: `https://publisher.newsplus.ink/auth/callback` (backward-compatible legacy route) or `https://publisher.newsplus.ink/auth/callback/linkedin`.
4. Copy Client ID / Secret into `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` (`LINKEDIN_API_VERSION=202611`).

### B. Meta — Facebook Pages (`facebook`) & Instagram Professional (`instagram`)
1. Create a Meta App (Business type) in [Meta for Developers](https://developers.facebook.com/apps/).
2. Add **Facebook Login for Business** and register valid OAuth redirect URIs:
   - `https://publisher.newsplus.ink/auth/callback/facebook`
   - `https://publisher.newsplus.ink/auth/callback/instagram`
3. Copy **App ID** & **App Secret** into `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` (`META_GRAPH_API_VERSION=v22.0`).
4. Required Permissions & Review:
   - **Facebook Pages**: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Discovers administered Pages via `/me/accounts` using long-lived Page tokens.
   - **Instagram**: `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`. Requires a **Business or Creator Professional** Instagram account linked to a Facebook Page, **JPEG-only** images (`image/jpeg`), and a **publicly reachable HTTPS `APP_URL`** for image containers (`image_url`) and non-buffered videos. Text-only IG posts and clickable caption links are blocked by the API.
   - **App Review**: Before external team/public Pages can publish, submit screencasts and switch the Meta App from **Development** to **Live Mode**.

### C. YouTube (`youtube`)
1. Create OAuth 2.0 Web Client credentials in [Google Cloud Console](https://console.cloud.google.com/apis/credentials) with **YouTube Data API v3** enabled.
2. Redirect URI: `https://publisher.newsplus.ink/auth/callback/youtube`.
3. Scopes: `youtube.upload`, `youtube.readonly`, `userinfo.profile` (`access_type=offline`, `prompt=consent`). Discovers all channels managed by the authorized Google account (`mine=true&maxResults=50`).
4. **Compliance Audit Lock (`YOUTUBE_APP_AUDITED`)**:
   - Default is `false`. Google restricts videos uploaded by **unaudited** API projects created after July 28, 2020 to **`private`** visibility.
   - News+ Social Publisher blocks `public` and `unlisted` YouTube uploads until you pass YouTube API Services compliance audit and explicitly set `YOUTUBE_APP_AUDITED=true`.

### D. TikTok (`tiktok`)
1. Create an App in the [TikTok Developer Portal](https://developers.tiktok.com/) with **Login Kit** and **Content Posting API** products.
2. Redirect URI (PKCE S256 required): `https://publisher.newsplus.ink/auth/callback/tiktok`.
3. Scopes: `user.info.basic`, `video.upload`, `video.publish`.
4. **Compliance Audit Lock (`TIKTOK_APP_AUDITED`)**:
   - Default is `false`. Unaudited TikTok apps in Sandbox/audit review can only Direct Post with **`SELF_ONLY` (Private)** visibility (or send drafts via `MEDIA_UPLOAD` Inbox).
   - Photo carousels (`PULL_FROM_URL`) additionally require a **verified HTTPS domain** matching `APP_URL`.
   - Set `TIKTOK_APP_AUDITED=true` only after TikTok approves your Content Posting API audit.

---

## 2. Namecheap / cPanel Node.js Deployment

### Step 1 — Create the Node.js App in cPanel
Open **Setup Node.js App** in cPanel and configure:
- **Node.js version:** `22.x` (production uses Node.js 22 and PostgreSQL)
- **Application mode:** `Production`
- **Application root:** `/home/newsycpt/news-social-publisher` *(isolated from `newsplus.ink`)*
- **Application URL:** `https://publisher.newsplus.ink` *(AutoSSL enabled)*
- **Application startup file:** `dist-server/server.js`

### Step 2 — Configure Environment Variables
Add these variables in cPanel **Setup Node.js App** (or `.env` outside public web roots):
- `NODE_ENV=production`, `PORT=3000`, `APP_URL=https://publisher.newsplus.ink`
- `DATABASE_URL=postgresql://...` *(or `SQLITE_PATH=./data/newsplus_publisher.db` on Node 22+)*
- `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY` (64 hex chars each), `ADMIN_EMAIL`, `ADMIN_PASSCODE`
- `GEMINI_API_KEY`, `NEWSPLUS_API_BASE=https://newsplus.ink`
- `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_API_VERSION=202611`
- `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `META_GRAPH_API_VERSION=v22.0`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_APP_AUDITED=false`
- `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_APP_AUDITED=false`

### Step 3 — Install the approved release
Build, lint, and test the exact source in GitHub Actions before creating the release ZIP. Do not use the production cPanel server as the development or test environment. The ZIP must contain the already-built `dist/` and `dist-server/` directories plus `package.json` and `package-lock.json`.

Run in SSH only after the release has passed CI and been approved:
```bash
export PATH=/opt/alt/alt-nodejs22/root/usr/bin:$PATH
cd /home/newsycpt/news-social-publisher
npm ci --omit=dev
mkdir -p data/uploads
```

Keep the existing production `.env`, uploaded media, PostgreSQL database, and OAuth tokens. Do not overwrite or regenerate secrets during an application-only release.

### Step 4 — Database Backups, Migrations & Rollback
- **Always take a full database backup before any approved schema migration:**
  ```bash
  # PostgreSQL backup
  pg_dump "$DATABASE_URL" --format=custom --file="backup-$(date +%Y%m%d-%H%M%S).dump"

  # SQLite backup (run with Node.js app stopped or using sqlite3 .backup)
  cp data/newsplus_publisher.db "data/newsplus_publisher.db.bak-$(date +%Y%m%d-%H%M%S)"
  ```
- Do not rerun migrations merely because application files are being replaced. Inspect the release notes and migration ledger first; execute only newly introduced migrations, after a verified backup. Migrations `001` through `008` are included. Production already has migrations `001` through `007`; this release adds `008_hourly_default_schedule.sql`. After confirming a fresh PostgreSQL backup, run the migration command in Step 5 only if migration `008` is not already recorded in `schema_migrations`.
- **Migration `006_multi_account_uniqueness.sql`** replaces `(article_id, platform)` uniqueness with destination-level uniqueness (`(article_id, account_id)` for active posts and `(article_id, platform)` when `account_id` is empty) so one News+ article can be distributed independently to multiple Pages/accounts on the same platform while preventing duplicates on the same account.
- **Migration `007_auto_scheduler.sql`** adds `auto_publish_config` (seeded with `enabled = false`, `daily_target = 10`, `approval_mode = 'approval_required'`, and the original 10 `Africa/Kigali` times), `auto_publish_slots`, `worker_locks` (cross-process worker mutex), and post pause/auto-schedule metadata.
- **Migration `008_hourly_default_schedule.sql`** changes only the untouched original default configuration to 13 hourly slots from 08:00 through 20:00 Africa/Kigali and `daily_target = 13`. It preserves any administrator-customized schedule or target. Scheduler remains disabled and approval-required.
- **PostgreSQL Fail-Closed Guarantee:** Whenever `DATABASE_URL` is configured (non-empty), PostgreSQL is mandatory. If connection verification or migrations fail, initialization closes any failed pool, resets state, logs a credential-redacted `[DATABASE-FATAL]` error, and aborts startup rather than silently falling back to an empty SQLite database.
- **Rollback Procedure:** If an application-only upgrade fails smoke checks, stop the cPanel Node.js application and restore the previous application release files while preserving the current `.env` and user uploads. Restore the database only if the approved release changed schema/data and the rollback plan requires it; database restoration is destructive and must be verified separately.

### Step 5 — Apply an approved pending migration
If the production `schema_migrations` ledger does not yet contain `008_hourly_default_schedule.sql`, and only after the verified PostgreSQL backup above, run:
```bash
export PATH=/opt/alt/alt-nodejs22/root/usr/bin:$PATH
cd /home/newsycpt/news-social-publisher
NODE_ENV=production node dist-server/server/migrate.js
```
Confirm migration `008_hourly_default_schedule.sql` appears in `schema_migrations`. The migration is guarded to update only the original untouched default schedule; customized configurations are preserved. Do not run this command before the backup or if migration `008` is already applied.

### Step 6 — 1-Minute Durable Scheduler & Worker Cron Job
The server-side worker runs both automatically inside the long-lived Node process and via external 1-minute cPanel cron using the database `worker_locks` lease so overlapping executions cannot race:
```bash
* * * * * cd /home/newsycpt/news-social-publisher && NODE_ENV=production /opt/alt/alt-nodejs22/root/usr/bin/node dist-server/server/worker.js --once >> /home/newsycpt/logs/publisher-worker.log 2>&1
```

### Step 7 — Restart & Verify Health
```bash
curl -sf https://publisher.newsplus.ink/api/health
```
