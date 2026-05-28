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
 * Transport: prefers the CONSUMER service binding (direct sub-ms RPC
 * into the consumer worker). Falls back to a public-domain fetch on
 * `CONSUMER_WORKER_URL` so callers running before the new binding is
 * deployed (or in unit tests with no env) still work.
 *
 * Fire-and-forget. Failures are logged, never thrown — a missing
 * invalidation just means the UI stays stale until the next user action
 * or page navigation, not that the underlying write failed.
 */

import { getEnvAsync } from "@/lib/cf-context";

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

interface ConsumerBinding {
  fetch: (input: Request | string, init?: RequestInit) => Promise<Response>;
}

export async function pushInvalidate(
  userId: string,
  tables: ReadonlyArray<InvalidateTable>,
): Promise<void> {
  if (tables.length === 0) return;

  const secret = process.env.JOBS_TRIGGER_SECRET;
  if (!secret) return;

  const body = JSON.stringify({
    userId,
    invalidate: { tables: Array.from(tables) },
  });
  const headers = {
    "content-type": "application/json",
    "x-jobs-secret": secret,
  };

  // Prefer the service binding — single in-process RPC into the consumer
  // worker, no DNS / TLS / HTTP overhead.
  try {
    const env = await getEnvAsync().catch(() => null);
    const consumer = (env as unknown as { CONSUMER?: ConsumerBinding } | null)?.CONSUMER;
    if (consumer) {
      const res = await consumer.fetch("https://internal/__notify-internal", {
        method: "POST",
        headers,
        body,
      });
      if (!res.ok && res.status !== 404) {
        console.error("[realtime] invalidate (binding) returned", res.status);
      }
      return;
    }
  } catch (err) {
    console.error(
      "[realtime] invalidate via binding failed, falling back to fetch:",
      err instanceof Error ? err.message : err,
    );
  }

  // Fallback: public fetch — same payload, same auth header.
  const consumerUrl = process.env.CONSUMER_WORKER_URL;
  if (!consumerUrl) return;
  try {
    const res = await fetch(`${consumerUrl.replace(/\/$/, "")}/__notify-internal`, {
      method: "POST",
      headers,
      body,
    });
    if (!res.ok && res.status !== 404) {
      console.error("[realtime] invalidate (fetch) returned", res.status);
    }
  } catch (err) {
    console.error(
      "[realtime] invalidate push failed:",
      err instanceof Error ? err.message : err,
    );
  }
}
