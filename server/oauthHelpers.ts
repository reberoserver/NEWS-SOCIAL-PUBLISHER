import crypto from 'node:crypto';
import type { SocialPlatform } from '../shared/types.ts';
import { getPlatformSpec } from '../shared/platforms.ts';
import { getDb } from './db.ts';
import {
  decryptSecret,
  encryptSecret,
  getAppUrl,
  getSessionSecret,
  timingSafeEqualStrings,
} from './security.ts';

const STATE_TTL_MS = 10 * 60 * 1000;

export const OAUTH_STATE_COOKIE_NAME = 'linkedin_oauth_nonce';
export const SESSION_COOKIE_NAME = 'np_publisher_session';

export function getLinkedInRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

export function getPlatformRedirectUri(platform: SocialPlatform): string {
  const spec = getPlatformSpec(platform);
  return `${getAppUrl()}${spec.oauthCallbackPath}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier, 'utf8')
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

export async function createOAuthState(
  userId: string,
  options: {
    platform?: SocialPlatform;
    codeVerifier?: string;
    redirectUri?: string;
  } = {},
): Promise<{ state: string; nonce: string }> {
  const db = await getDb();
  const nowIso = new Date().toISOString();
  await db.run('DELETE FROM oauth_states WHERE expires_at <= ?', [nowIso]);

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + STATE_TTL_MS).toISOString();
  const platform = options.platform ?? 'linkedin';
  const codeVerifierEnc = options.codeVerifier ? encryptSecret(options.codeVerifier) : '';
  const redirectUri = options.redirectUri ?? getPlatformRedirectUri(platform);

  await db.run(
    `INSERT INTO oauth_states (
       state_hash, nonce_hash, user_id, platform, code_verifier_enc, redirect_uri, expires_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sha256Hex(state),
      sha256Hex(nonce),
      userId,
      platform,
      codeVerifierEnc,
      redirectUri,
      expiresAt,
      nowIso,
    ],
  );

  return { state, nonce };
}

export async function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): Promise<{ valid: boolean; userId?: string }> {
  const res = await consumePlatformOAuthState(incomingState, cookieNonce);
  if (!res.valid) return { valid: false };
  return { valid: true, userId: res.userId };
}

export async function consumePlatformOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
  expectedPlatform?: SocialPlatform,
): Promise<{
  valid: boolean;
  userId?: string;
  platform?: SocialPlatform;
  codeVerifier?: string;
  redirectUri?: string;
}> {
  if (!incomingState || !cookieNonce) return { valid: false };

  const db = await getDb();
  const stateHash = sha256Hex(incomingState);
  const nonceHash = sha256Hex(cookieNonce);

  const entry = await db.get<{
    user_id: string;
    nonce_hash: string;
    platform: string;
    code_verifier_enc: string;
    redirect_uri: string;
    expires_at: string | Date;
  }>(
    'SELECT user_id, nonce_hash, platform, code_verifier_enc, redirect_uri, expires_at FROM oauth_states WHERE state_hash = ?',
    [stateHash],
  );

  if (!entry) return { valid: false };
  if (expectedPlatform && entry.platform !== expectedPlatform) {
    return { valid: false };
  }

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

  let codeVerifier = '';
  if (entry.code_verifier_enc) {
    try {
      codeVerifier = decryptSecret(entry.code_verifier_enc);
    } catch {
      return { valid: false };
    }
  }

  return {
    valid: true,
    userId: entry.user_id,
    platform: (entry.platform || 'linkedin') as SocialPlatform,
    codeVerifier,
    redirectUri: entry.redirect_uri || '',
  };
}

export function buildSignedMediaUrl(filename: string, ttlSec = 900): string {
  const exp = Math.floor(Date.now() / 1000) + Math.max(ttlSec, 60);
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${filename}:${exp}`, 'utf8')
    .digest('hex');
  return `${getAppUrl()}/api/media/public/${encodeURIComponent(filename)}?exp=${exp}&sig=${sig}`;
}

export function verifySignedMediaToken(
  filename: string,
  expRaw: string | undefined,
  sigRaw: string | undefined,
): boolean {
  if (!filename || !expRaw || !sigRaw) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${filename}:${exp}`, 'utf8')
    .digest('hex');
  return timingSafeEqualStrings(sigRaw, expectedSig);
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
  platformLabel = 'Social Account',
  platform?: SocialPlatform,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', ...(platform ? { platform } : {}) }
    : {
        type: 'OAUTH_AUTH_ERROR',
        error: errorMessage || `${platformLabel} authentication failed`,
        ...(platform ? { platform } : {}),
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? `${platformLabel} connected. This window will close automatically.`
    : `${platformLabel} connection failed: ${errorMessage || 'Please close this window and try again.'}`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${platformLabel.replace(/</g, '&lt;')} OAuth Callback — News+ Social Publisher</title>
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
