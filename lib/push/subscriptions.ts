/**
 * push_subscriptions store (compound-notifs / DB_NOTIFS).
 *
 * Binding-first like lib/notification-prefs.ts — takes a D1Database so it
 * works identically on the main worker (env.DB_NOTIFS from getEnvAsync) and
 * the consumer worker (env.DB_NOTIFS injected into the handler).
 *
 * The endpoint is the natural key. Re-subscribe from the same browser is an
 * idempotent UPSERT (a browser can rotate p256dh/auth without changing the
 * endpoint, so we refresh them). Dead endpoints (push service 404/410) are
 * deleted on the next send; chronically-failing ones are pruned at a
 * threshold so a permanently-broken device doesn't get retried forever.
 */

import type { D1Database } from "@cloudflare/workers-types";

export interface StoredPushSubscription {
  endpoint: string;
  p256dh:   string;
  auth:     string;
}

/** Bump-on-failure threshold past which a subscription is retired. */
const MAX_PUSH_FAILURES = 5;

export async function savePushSubscription(
  db: D1Database,
  userId: string,
  sub: StoredPushSubscription,
  userAgent: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, last_success_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id    = excluded.user_id,
         p256dh     = excluded.p256dh,
         auth       = excluded.auth,
         user_agent = excluded.user_agent,
         failure_count = 0`,
    )
    .bind(crypto.randomUUID(), userId, sub.endpoint, sub.p256dh, sub.auth, userAgent)
    .run();
}

/** Remove one subscription. Scoped by user_id so a leaked endpoint can't
 *  delete someone else's row. */
export async function removePushSubscription(
  db: D1Database,
  userId: string,
  endpoint: string,
): Promise<void> {
  await db
    .prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?`)
    .bind(userId, endpoint)
    .run();
}

interface RawSubRow {
  endpoint: string;
  p256dh:   string;
  auth:     string;
}

/** Every active subscription for a user — the fan-out set on notify(). */
export async function listPushSubscriptions(
  db: D1Database,
  userId: string,
): Promise<StoredPushSubscription[]> {
  const { results } = await db
    .prepare(`SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?`)
    .bind(userId)
    .all<RawSubRow>();
  return results ?? [];
}

export async function countPushSubscriptions(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?`)
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Mark a delivery outcome. `gone` deletes immediately; a transient failure
 *  bumps the counter and prunes once it crosses the threshold. */
export async function recordPushResult(
  db: D1Database,
  endpoint: string,
  outcome: "ok" | "gone" | "failed",
): Promise<void> {
  if (outcome === "ok") {
    await db
      .prepare(`UPDATE push_subscriptions SET last_success_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), failure_count = 0 WHERE endpoint = ?`)
      .bind(endpoint)
      .run();
    return;
  }
  if (outcome === "gone") {
    await db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).bind(endpoint).run();
    return;
  }
  // transient failure — bump, then prune if chronically failing.
  await db
    .prepare(`UPDATE push_subscriptions SET failure_count = failure_count + 1 WHERE endpoint = ?`)
    .bind(endpoint)
    .run();
  await db
    .prepare(`DELETE FROM push_subscriptions WHERE endpoint = ? AND failure_count >= ?`)
    .bind(endpoint, MAX_PUSH_FAILURES)
    .run();
}
