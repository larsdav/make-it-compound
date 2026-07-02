/**
 * Web Push fan-out — send one notification to every device a user has
 * subscribed, then reconcile the store against the delivery outcomes.
 *
 * Called from the consumer worker's /__notify-internal handler, right after
 * it broadcasts to the live NotificationHub WebSocket(s). The WebSocket path
 * reaches OPEN tabs; this path reaches CLOSED ones — together they cover the
 * whole re-engagement surface. Closed-tab delivery is the entire point of
 * Web Push, so this runs even when a socket broadcast already happened.
 *
 * Gating is upstream: lib/notifications.notify() applies the user's in-app
 * notification preference BEFORE it posts here, so a muted category never
 * reaches this function. We do not re-check prefs.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { sendWebPush, type VapidKeys } from "@/lib/push/web-push";
import { listPushSubscriptions, recordPushResult } from "@/lib/push/subscriptions";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { logger } from "@/lib/log";

const log = logger.child({ module: "push.fanout" });

/** The shape the service worker's `push` handler expects (public/sw.js). */
export interface PushPayload {
  title: string;
  body?: string;
  /** Deep link opened on click. */
  url?:  string;
  /** Collapse/replace key — also the notification tag in the SW. */
  tag?:  string;
}

export interface FanoutResult {
  sent: number;
  gone: number;
  failed: number;
}

/**
 * Encrypt + deliver `payload` to all of `userId`'s subscriptions in parallel,
 * updating each row's success/failure state. Never throws — a push problem
 * must never bubble into the notify() write path.
 */
export async function fanoutWebPush(
  db: D1Database,
  vapid: VapidKeys,
  userId: string,
  payload: PushPayload,
  /** Wrangler `ENVIRONMENT` var — pass it so the deployed dev worker never
   *  pushes to real browsers (same contract as email + FCM; audit 2026-07-01,
   *  the Web-Push twin of NOTIF-1). Omitted = jest/local, no suppression. */
  environment?: string,
): Promise<FanoutResult> {
  if (suppressOutboundMessaging(environment)) {
    log.info("web_push_suppressed_non_prod", { userId });
    return { sent: 0, gone: 0, failed: 0 };
  }
  const subs = await listPushSubscriptions(db, userId).catch(() => []);
  if (subs.length === 0) return { sent: 0, gone: 0, failed: 0 };

  const result: FanoutResult = { sent: 0, gone: 0, failed: 0 };
  await Promise.all(
    subs.map(async (sub) => {
      const r = await sendWebPush(sub, payload, vapid, {
        topic:    payload.tag,
        urgency:  "normal",
        // Bills/anomalies are still useful hours later; keep them a day.
        ttlSeconds: 24 * 60 * 60,
      });
      await recordPushResult(db, sub.endpoint, r.status).catch(() => undefined);
      if (r.status === "ok") result.sent++;
      else if (r.status === "gone") result.gone++;
      else result.failed++;
    }),
  );
  if (result.gone > 0) {
    log.warn("push_fanout_expired_subscriptions", { userId, gone: result.gone, sent: result.sent });
  }
  log.info("push_fanout_complete", { userId, ...result });
  return result;
}
