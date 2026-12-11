# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Concurrent Token Refresh Race | `server/publisher.ts` | 35 | Parallel publishes targeting the same social account could simultaneously send a single-use rotating refresh token to OAuth providers, revoking the session for concurrent jobs. | High | Fixed | Added a per-account async mutex (`withAccountRefreshLock`) wrapping token refresh and added an inside-lock database re-read so subsequent jobs reuse the newly stored access token. |
| Cross-Process Worker Overlap | `server/scheduler.ts` | 91 | Multiple Node processes or overlapping cron invocations could plan duplicate daily auto-publish slots or evaluate due posts simultaneously. | Medium | Fixed | Added transactional database lease locking (`worker_locks` table via `acquireWorkerLock` / `releaseWorkerLock`) protecting `runWorkerTick` and `planDailyAutoPublish`. |
| Unassigned Article Destination Collision | `server/publisher.ts` | 347 | Auto-resolving an unassigned account for an article post could pick an account that already held a non-cancelled post for that article, failing on the destination unique index after external publishing. | Medium | Fixed | Added a `NOT EXISTS` filter excluding social accounts that already hold a non-cancelled post for the same `article_id` before acquiring the publish lock. |
| Silent Media Omission on LinkedIn | `server/platforms/linkedin.ts` | 290 | If explicit image attachments failed to fetch remotely on a post without an article link, LinkedIn fell back to publishing text-only without notifying the user. | Low | Fixed | Raised a permanent error when explicit image attachments cannot be loaded and no fallback article URL is configured. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Secrets & Token Encryption | `server/security.ts` | OAuth access/refresh tokens and runtime credentials are encrypted at rest with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`, optionally KEK-wrapped) and never exposed in browser API responses. |
| Authentication & Role Authorization | `server.ts` | Session cookies (`HttpOnly`, `SameSite=Lax`, HMAC-signed) and role checks (`admin`, `editor`, `viewer`) guard state-changing routes and admin scheduler controls. |
| SSRF Protection on External Media & Feeds | `server/security.ts` | `validateExternalHttpUrl` rejects non-HTTP(S) schemes, localhost, link-local, and private RFC1918/ULA network ranges before outbound fetches. |
| Media Upload Validation & Path Confinement | `server/publisher.ts` | Uploads verify binary magic bytes (`validateMediaMagicBytes`), store under randomized filenames, and enforce strict directory prefix checks (`resolved.startsWith(baseDir + path.sep)`). |
| Signed Media URLs | `server/oauthHelpers.ts` | Public media proxy endpoints for Meta/TikTok verify HMAC-SHA256 signatures and expiration timestamps before streaming local uploads. |
| SQL Parameterization | `server/db.ts` | Database queries across both SQLite and PostgreSQL use bound parameters (`?` / `$n`) rather than string interpolation. |

## PoC Verification

### Concurrent Single-Use Refresh Token Protection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Race Condition on Single-Use OAuth Refresh Tokens |
| Impact | High |
| Affected File | `server/publisher.ts:482` |
| Test Scenario | Dispatch 4 parallel `executePublishPost` calls targeting a single TikTok account whose token is inside the 5-minute expiration window. |

#### How It Was Fixed
Each refresh operation enters `withAccountRefreshLock(account.id, ...)` in `server/publisher.ts`, re-queries `social_accounts` after acquiring the mutex, and reuses the freshly persisted token if another coroutine already refreshed it.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | 4 `executePublishPost` calls detect `token_expires_at` within 5 minutes at `server/publisher.ts:478` | All 4 queue on `withAccountRefreshLock(account.id)` |
| 2 | First coroutine refreshes once and writes updated encrypted tokens to `social_accounts` at `server/publisher.ts:511` | `refreshCalls` increments to `1` |
| 3 | Coroutines 2–4 re-read `social_accounts` at `server/publisher.ts:484`, see valid expiry > 5 minutes, and decrypt the stored token at `server/publisher.ts:499` | **Handled Safely** (1 refresh call total; all 4 publishes succeed) |

#### Conclusion
**Fix Verified** - Verified by automated test #24 in `server/scheduler.test.ts` (`refreshCalls === 1`, 4/4 parallel publishes succeeded, rotated refresh token preserved).

### Cross-Process Scheduler Lease Lock

#### Summary
| Field | Value |
|---|---|
| Issue Type | Overlapping Background Worker Execution |
| Impact | Medium |
| Affected File | `server/scheduler.ts:91` |
| Test Scenario | Two distinct worker owners (`worker-a` and `worker-b`) attempt to acquire `'test_lock'` simultaneously before release. |

#### How It Was Fixed
`acquireWorkerLock` atomically updates expired rows or inserts a new lock row with `ON CONFLICT(lock_name) DO NOTHING`, returning `false` whenever an active unexpired lease exists for another owner.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `worker-a` calls `acquireWorkerLock(db, 'test_lock', 'worker-a', 60_000)` at `server/scheduler.ts:91` | Returns `true` |
| 2 | `worker-b` calls `acquireWorkerLock(db, 'test_lock', 'worker-b', 60_000)` while lease is active | `UPDATE ... WHERE expires_at <= ?` affects 0 rows; insert conflicts; returns `false` |
| 3 | `worker-a` calls `releaseWorkerLock`; `worker-b` retries | **Handled Safely** (lock released and cleanly re-acquired) |

#### Conclusion
**Fix Verified** - Verified by automated test #23 in `server/scheduler.test.ts` (`lock1 === true`, `lock2 === false`, `lock3 === true`).
