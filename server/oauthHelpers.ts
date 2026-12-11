import crypto from 'node:crypto';
import { getDb } from './db.ts';
import { getAppUrl } from './security.ts';

const STATE_TTL_MS = 10 * 60 * 1000;

export const OAUTH_STATE_COOKIE_NAME = 'linkedin_oauth_nonce';
export const SESSION_COOKIE_NAME = 'np_publisher_session';

export function getLinkedInRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export async function createOAuthState(userId: string): Promise<{ state: string; nonce: string }> {
  const db = await getDb();
  const nowIso = new Date().toISOString();
  await db.run('DELETE FROM oauth_states WHERE expires_at <= ?', [nowIso]);

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + STATE_TTL_MS).toISOString();

  await db.run(
    `INSERT INTO oauth_states (state_hash, nonce_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [sha256Hex(state), sha256Hex(nonce), userId, expiresAt, nowIso],
  );

  return { state, nonce };
}

export async function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): Promise<{ valid: boolean; userId?: string }> {
  if (!incomingState || !cookieNonce) return { valid: false };

  const db = await getDb();
  const stateHash = sha256Hex(incomingState);
  const nonceHash = sha256Hex(cookieNonce);

  const entry = await db.get<{
    user_id: string;
    nonce_hash: string;
    expires_at: string | Date;
  }>('SELECT user_id, nonce_hash, expires_at FROM oauth_states WHERE state_hash = ?', [stateHash]);

  if (!entry) return { valid: false };

  // Validate expiry BEFORE consuming so expired states are never accepted
  const expiresMs = new Date(entry.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return { valid: false };
  }

  // Validate nonce in constant time BEFORE consuming so wrong-nonce probes cannot invalidate a live state
  const expectedBuf = Buffer.from(entry.nonce_hash, 'utf8');
  const actualBuf = Buffer.from(nonceHash, 'utf8');
  const matched =
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!matched) return { valid: false };

  // Atomic conditional deletion ensures concurrent callbacks cannot both succeed
  const nowIso = new Date().toISOString();
  const delRes = await db.run(
    'DELETE FROM oauth_states WHERE state_hash = ? AND nonce_hash = ? AND expires_at > ?',
    [stateHash, nonceHash, nowIso],
  );
  if (delRes.changes !== 1) return { valid: false };

  return { valid: true, userId: entry.user_id };
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'LinkedIn authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'LinkedIn account connected. This window will close automatically.'
    : `LinkedIn connection failed: ${errorMessage || 'Please close this window and try again.'}`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>LinkedIn OAuth Callback — News+ Social Publisher</title>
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
    <p>${statusText.replace(/</g, '&lt;')}</p>
  </body>
</html>`;
}
