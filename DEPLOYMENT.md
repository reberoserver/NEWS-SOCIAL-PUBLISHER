# News+ Social Publisher — Deployment & LinkedIn Setup Guide

**Owner:** Rebero Incorporated Tech Ltd  
**Target Profile:** https://www.linkedin.com/in/musonijulius/

---

## 1. LinkedIn Developer App Setup

1. Sign in to the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps) and click **Create app**.
2. Fill in App Name (`News+ Social Publisher`), associate your LinkedIn Page, upload a logo, and accept terms.
3. Open the **Products** tab and request/add both self-serve products:
   - **Sign In with LinkedIn using OpenID Connect** (grants `openid`, `profile`, `email` for `/v2/userinfo`).
   - **Share on LinkedIn** (grants `w_member_social` for personal profile publishing via `POST /rest/posts` and `POST /rest/images?action=initializeUpload`).
   *(Note: Publishing to a LinkedIn Company/Organization Page later requires requesting LinkedIn's **Community Management API** product with business verification.)*
4. Open the **Auth** tab and add your exact **Authorized redirect URLs**:
   - `<YOUR_APP_URL>/auth/callback`
   - *(In AI Studio, add both your Development App URL and Shared App URL `/auth/callback` paths.)*
5. Copy your **Client ID** and **Client Secret** into `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET`.

---

## 2. Namecheap / cPanel Node.js Deployment

1. **Create a Node.js App in cPanel** (*Setup Node.js App*):
   - Node.js version: `22.x` (required for built-in `node:sqlite` or Node native type-stripping; PostgreSQL via `pg` works on Node 20+ as well).
   - Application mode: `Production`
   - Application root: e.g. `/home/<cpanel_user>/newsplus-social-publisher` (isolated from your main `newsplus.ink` directory).
   - Application URL: e.g. `https://publisher.newsplus.ink` (with SSL/AutoSSL enabled).
   - Application startup file: `server.ts` (or set npm script `start`).
2. **Configure Environment Variables** (in cPanel Node.js App UI or `.env`):
   - `NODE_ENV=production`
   - `PORT=3000` (or cPanel assigned port)
   - `APP_URL=https://publisher.newsplus.ink`
   - `LINKEDIN_CLIENT_ID=...`
   - `LINKEDIN_CLIENT_SECRET=...`
   - `LINKEDIN_API_VERSION=202611`
   - `GEMINI_API_KEY=...`
   - `DATABASE_URL=postgresql://user:pass@localhost:5432/newsplus_publisher` *(or leave empty to use `SQLITE_PATH=./data/newsplus_publisher.db`)*
   - `SESSION_SECRET=<64-char random hex>`
   - `TOKEN_ENCRYPTION_KEY=<64-char random hex (32 bytes)>`
   - `ADMIN_EMAIL=reberoedu@gmail.com`
3. **Install, Migrate & Build**:
   ```bash
   npm install --omit=dev
   npm run migrate
   npm run build
   ```
4. **Background Worker & Cron Job**:
   - The Express server runs an in-process scheduler tick every 30 seconds.
   - To guarantee scheduled posts fire even if cPanel Passenger sleeps idle Node processes, add a cPanel Cron Job running every minute:
     ```bash
     * * * * * cd /home/<cpanel_user>/newsplus-social-publisher && /path/to/node server/worker.ts --once >> /home/<cpanel_user>/logs/publisher-worker.log 2>&1
     ```

---

## 3. First Real LinkedIn Publication Checklist

1. Open the deployed app URL (`https://publisher.newsplus.ink`).
2. Claim the initial Administrator account (`reberoedu@gmail.com`) on the first-run setup screen.
3. Navigate to **Accounts & Setup**, verify your callback URL matches the LinkedIn Developer Portal, and click **Connect LinkedIn**.
4. Authorize `openid profile email w_member_social` in the LinkedIn popup window.
5. Open **News+ Feed** -> click **Sync News+ Articles** -> click **AI Draft** or **Quick Draft** (or compose manually in **Content Studio**).
6. Review the LinkedIn post preview, click **Approve Post**, and either click **Publish Now** or **Schedule** an Africa/Kigali slot.
