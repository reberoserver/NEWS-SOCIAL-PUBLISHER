# News+ Social Publisher — Deployment & LinkedIn Setup Guide

**Owner:** Rebero Incorporated Tech Ltd  
**Target LinkedIn Profile:** https://www.linkedin.com/in/musonijulius/  
**Target Production URL:** https://publisher.newsplus.ink  
**Timezone:** Africa/Kigali (CAT, UTC+2)

---

## 1. LinkedIn Developer Portal Setup & Official API Requirements

1. Sign in to the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps) and click **Create app**.
2. Enter App Name (`News+ Social Publisher`), associate your LinkedIn Company Page, upload a logo, and accept the API Terms of Use.
3. Open the **Products** tab and enable both **self-serve** products (granted immediately without manual LinkedIn business review):
   - **Sign In with LinkedIn using OpenID Connect** — grants `openid`, `profile`, `email` for `GET https://api.linkedin.com/v2/userinfo` (`sub`, `name`, `email`, `picture`).
   - **Share on LinkedIn** — grants `w_member_social` for personal profile publishing via `POST https://api.linkedin.com/rest/posts` and `POST https://api.linkedin.com/rest/images?action=initializeUpload` (`JPEG`, `PNG`, and `GIF` images; `multiImage` requires 2–20 images).
   *(Note: Publishing to LinkedIn Organization / Company Pages in Phase 2 requires applying for LinkedIn's **Community Management API** product (`w_organization_social`) and completing LinkedIn's business verification & review process.)*
4. Open the **Auth** tab and register your exact **Authorized redirect URLs**:
   - Production: `https://publisher.newsplus.ink/auth/callback`
   - Staging / AI Studio Dev & Shared URLs (if used during verification): `<DEV_APP_URL>/auth/callback` and `<SHARED_APP_URL>/auth/callback`
5. Copy **Client ID** and **Client Secret** into `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET`.
6. **Version Header (`LinkedIn-Version`):** Versioned endpoints (`/rest/posts`, `/rest/images`) require `X-Restli-Protocol-Version: 2.0.0` and `LinkedIn-Version: YYYYMM`. LinkedIn supports each monthly version for at least 12 months from release before sunsetting. Default active version: `202611` (November 2026 release; `202604` is also documented).

---

## 2. Namecheap / cPanel Node.js Deployment

### Step 1 — Create the Node.js App in cPanel
Open **Setup Node.js App** in cPanel and configure:
- **Node.js version:** `20.x` (use PostgreSQL `DATABASE_URL`) or `22.x` (supports PostgreSQL or built-in `node:sqlite`)
- **Application mode:** `Production`
- **Application root:** `/home/<cpanel_user>/newsplus-social-publisher` *(must remain completely isolated from your live `newsplus.ink` and Veritas directories)*
- **Application URL:** `https://publisher.newsplus.ink` *(enable **AutoSSL** / SSL certificate in cPanel before running OAuth)*
- **Application startup file:** `dist-server/server.js`

### Step 2 — Configure Environment Variables
Add these variables in the cPanel **Setup Node.js App** environment variable editor (or `.env` outside public web roots; never commit secrets):

- `NODE_ENV=production`
- `PORT=3000` *(or the port assigned by cPanel Passenger)*
- `APP_URL=https://publisher.newsplus.ink`
- `LINKEDIN_CLIENT_ID=<your_linkedin_client_id>`
- `LINKEDIN_CLIENT_SECRET=<your_linkedin_client_secret>`
- `LINKEDIN_API_VERSION=202611`
- `GEMINI_API_KEY=<your_gemini_api_key>`
- `DATABASE_URL=postgresql://<db_user>:<db_password>@localhost:5432/<db_name>` *(recommended for cPanel multi-process reliability; set `PGSSL=disable` only if local Postgres does not accept SSL)*
- `SQLITE_PATH=./data/newsplus_publisher.db` *(only used if `DATABASE_URL` is blank on Node 22.5+)*
- `SESSION_SECRET=<generate 64 random hex chars>`
- `TOKEN_ENCRYPTION_KEY=<generate 64 random hex chars (32 bytes)>`
- `ADMIN_EMAIL=reberoedu@gmail.com`
- `ADMIN_PASSCODE=<optional initial override passcode>`
- `NEWSPLUS_API_BASE=https://newsplus.ink`

Generate strong secrets in SSH:
```bash
node -e "console.log('SESSION_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('TOKEN_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

### Step 3 — Install, Verify, Build, Prune & Migrate
Enter the cPanel Node.js virtual environment in SSH (or run the build locally/CI before uploading), then execute **in exact order**:

```bash
cd /home/<cpanel_user>/newsplus-social-publisher

# 1. Install all dependencies including devDependencies (esbuild, vite, typescript, tsx)
#    --include=dev ensures devDependencies install even when NODE_ENV=production is set.
npm install --include=dev

# 2. Type-check, run automated tests, and compile client + server bundles
npm run lint
npm test
npm run build

# 3. Remove devDependencies once dist/ and dist-server/ are compiled
npm prune --omit=dev

# 4. Verify writable data/uploads directory and apply database migrations
mkdir -p data/uploads
NODE_ENV=production node dist-server/server/migrate.js
```

> **Production Startup Guarantee:** After `npm prune --omit=dev`, `dist-server/server.js`, `dist-server/server/migrate.js`, and `dist-server/server/worker.js` are standalone ESM bundles and start directly on `node` without `tsx` or TypeScript runtime dependencies.

### Step 4 — Configure Database Backups
- For PostgreSQL (`DATABASE_URL`), schedule a daily cPanel backup / `pg_dump` job for `<db_name>` before any schema upgrade.
- Migrations run inside transactions (`001_initial.sql`, `002_indexes_and_validation.sql`, `003_oauth_and_worker_locks.sql`) and record state in `schema_migrations`.

### Step 5 — Configure the 1-Minute Scheduler Cron Job
Because cPanel Passenger can sleep idle web workers, configure a 1-minute cPanel **Cron Job** executing the compiled worker:

```bash
* * * * * cd /home/<cpanel_user>/newsplus-social-publisher && NODE_ENV=production /opt/alt/alt-nodejs22/root/usr/bin/node dist-server/server/worker.js --once >> /home/<cpanel_user>/logs/publisher-worker.log 2>&1
```
*(Replace `/opt/alt/alt-nodejs22/root/usr/bin/node` with the exact Node binary path displayed at the top of cPanel's Setup Node.js App page.)*

- **Concurrency & Crash Safety:** `executePublishPost()` acquires a database-backed lease (`publish_lock_token`, `publish_lock_expires_at`) and renews `publish_lock_heartbeat_at` every 30 seconds while talking to LinkedIn. Slow active publications are never interrupted, and expired locks after a crash transition safely to `'failed'` (never auto-retrying uncertain external sends).
- **OAuth Multi-Process Safety:** OAuth CSRF `state` hashes and expiry timestamps live in the `oauth_states` table with atomic single-use deletion across restarts and worker processes.

### Step 6 — Restart & Verify Health
1. In cPanel **Setup Node.js App**, click **Restart** (or in SSH run `mkdir -p tmp && touch tmp/restart.txt` to trigger Phusion Passenger reload).
2. Verify the application is live and connected to the database:
   ```bash
   curl -sf https://publisher.newsplus.ink/api/health
   ```
   Expected JSON response:
   ```json
   {"ok":true,"dialect":"postgres","timestamp":"..."}
   ```

---

## 3. First Real LinkedIn Publication Checklist

1. Open `https://publisher.newsplus.ink`.
2. Claim the Administrator workspace (`reberoedu@gmail.com`) on the first-run setup screen.
3. Open **Accounts & Setup**, verify **Environment & Runtime Status** shows `Ready` for `APP_URL`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_API_VERSION`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, and `DATABASE_URL`.
4. Click **Connect LinkedIn** and authorize `openid profile email w_member_social` for `https://www.linkedin.com/in/musonijulius/`.
5. Open **News+ Feed** -> click **Sync News+ Articles** -> click **AI Draft** or **Quick Draft** (or compose manually in **Content Studio**).
6. Review the LinkedIn post preview, click **Approve Post** as Admin, and either click **Publish Now** or assign an **Africa/Kigali** scheduled slot in **Calendar**.
7. Confirm the returned `urn:li:...` Platform Post ID in **History & Audit** and verify on `https://www.linkedin.com/in/musonijulius/`.
