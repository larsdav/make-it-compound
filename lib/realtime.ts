/**
 * Live UI invalidation — server-side push.
 *
 * When server code mutates user-owned data the user might be looking at
 * (transactions synced from Plaid, balance refresh, subscription status
 * change, etc.) call `pushInvalidate(userId, tables)`. The user's open
 * NotificationHub Durable Object sockets receive an `invalidate` event;
 * `<RealtimeMount>` in the browser calls `router.refresh()` so the
 * server-rendered page re-runs with the new data.
 *
 * Fire-and-forget. Failures are logged, never thrown — a missing
 * invalidation just means the UI stays stale until the next user action
 * or page navigation, not that the underlying write failed.
 */

export type InvalidateTable =
  | "transactions"
  | "accounts"
  | "plaid_items"
  | "subscriptions"
  | "coach_access_log"
  | "categories"
  | "budgets"
  | "goals"
  | "debts"
  | "notifications";

export async function pushInvalidate(
  userId: string,
  tables: ReadonlyArray<InvalidateTable>,
): Promise<void> {
  const consumerUrl = process.env.CONSUMER_WORKER_URL;
  const secret = process.env.JOBS_TRIGGER_SECRET;
  if (!consumerUrl || !secret || tables.length === 0) return;

  try {
    const res = await fetch(`${consumerUrl.replace(/\/$/, "")}/__notify-internal`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-jobs-secret": secret,
      },
      body: JSON.stringify({
        userId,
        invalidate: { tables: Array.from(tables) },
      }),
    });
    if (!res.ok && res.status !== 404) {
      console.error("[realtime] invalidate push returned", res.status);
    }
  } catch (err) {
    console.error(
      "[realtime] invalidate push failed:",
      err instanceof Error ? err.message : err,
    );
  }
}
