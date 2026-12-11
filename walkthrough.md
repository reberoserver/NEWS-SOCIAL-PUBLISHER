# Security Summary

**Reviewed Files**: 26
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unsafe PostgreSQL-to-SQLite Fallback | `server/db.ts` | 436 | When `DATABASE_URL` was set and PostgreSQL connection or migration failed, `getDb()` silently fell back to opening an empty local SQLite database and retained stale initialization state. | High | Fixed | Made PostgreSQL strictly mandatory whenever `DATABASE_URL` is non-empty: closes the failed pool, resets cached promises/clients, redacts credentials/URIs from diagnostics, and throws `[DATABASE-FATAL]`. |
| PostgreSQL Boolean/Integer Type Mismatch | `server/scheduler.ts` | 143 | Scheduler, worker, settings, and post routes used SQLite integer literals (`= 1`, `= 0`) against PostgreSQL `BOOLEAN` columns (`is_paused`, `auto_scheduled`, `approval_required`, `is_secret`). | High | Fixed | Replaced integer literals/params on boolean columns with bound JS booleans across `server.ts`, `server/scheduler.ts`, `server/worker.ts`, `server/publisher.ts`, `server/newsplus.ts`, and `server/settingsStore.ts`. |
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

### PostgreSQL Fail-Closed Initialization & Secret Redaction

#### Summary
| Field | Value |
|---|---|
| Issue Type | Silent Database Fallback & Connection Secret Exposure |
| Impact | High |
| Affected File | `server/db.ts:436` |
| Test Scenario | Call `getDb()` with `DATABASE_URL` set to a PostgreSQL URI whose connection (`ECONNREFUSED`) or migration (`006_multi_account_uniqueness.sql`) fails while an `openSqliteClient` spy and `SQLITE_PATH` are present. |

#### How It Was Fixed
`getDb()` in `server/db.ts` executes `SELECT 1` and `runMigrations(client)` inside a dedicated PostgreSQL branch; on failure it closes the pool, clears `__newsplusDb` and `__newsplusDbInit`, strips credentials via `sanitizeDbErrorMessage`, and throws `[DATABASE-FATAL]` without invoking SQLite.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `getDb()` detects non-empty `DATABASE_URL` at `server/db.ts:440` | Enters mandatory PostgreSQL path (`setActiveSqlitePath(undefined)`) |
| 2 | `client.get('SELECT 1 AS ok')` or `runMigrate(client)` throws | Catch block closes pool (`client.close()`), resets `__newsplusDbInit = undefined`, and redacts URI/password |
| 3 | Throws `Error` prefixed with `[DATABASE-FATAL]` | **Handled Safely** (SQLite never opened; next `getDb()` call retries cleanly) |

#### Conclusion
**Fix Verified** - Verified by 6 automated regression tests in `server/db.test.ts` covering missing `DATABASE_URL`, valid PostgreSQL, connection failure, migration failure, promise reset, and secret redaction.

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
