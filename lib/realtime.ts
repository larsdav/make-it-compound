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
import { logger } from "@/lib/log";

const log = logger.child({ module: "realtime" });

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
  | "coach_messages"
  | "notifications";

interface ConsumerBinding {
  fetch: (input: Request | string, init?: RequestInit) => Promise<Response>;
}

export async function pushInvalidate(
  userId: string,
  tables: ReadonlyArray<InvalidateTable>,
): Promise<void> {
  if (tables.length === 0) return;
  return pushToHub(userId, { invalidate: { tables: Array.from(tables) } });
}

/**
 * Live session navigation (2026-06-12): a coach in session mode directs the
 * client's open app to a screen. The client sees a follow prompt (or
 * auto-follows once they opted in for the session) — view-state only, never
 * data. Same fire-and-forget transport as pushInvalidate.
 */
export async function pushSessionNav(
  clientUserId: string,
  path: string,
  coachName: string | null,
): Promise<void> {
  return pushToHub(clientUserId, { sessionNav: { path, coachName } });
}

async function pushToHub(
  userId: string,
  shape: { invalidate?: { tables: string[] }; sessionNav?: { path: string; coachName: string | null } },
): Promise<void> {
  const secret = process.env.JOBS_TRIGGER_SECRET;
  if (!secret) return;

  const body = JSON.stringify({ userId, ...shape });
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
        log.error("invalidate_binding_non_ok", { status: res.status });
      }
      return;
    }
  } catch (err) {
    log.error("invalidate_binding_failed_falling_back", { err });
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
      log.error("invalidate_fetch_non_ok", { status: res.status });
    }
  } catch (err) {
    log.error("invalidate_push_failed", { err });
  }
}
