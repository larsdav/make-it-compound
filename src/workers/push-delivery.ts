/**
 * Consumer-side notification delivery — live DO broadcast + Web Push fan-out.
 *
 * The main app delivers via lib/notifications.notify() (which POSTs to the
 * consumer's /__notify-internal). But code running INSIDE the consumer worker
 * — the fanout crons (bill reminders, etc.) — can't use notify(): it depends
 * on OpenNext's getEnvAsync, which only resolves in the Next.js worker. Those
 * paths historically wrote the notification row straight to D1 and stopped, so
 * they never reached open tabs OR push.
 *
 * This helper closes that gap: given a notification the caller has already
 * persisted, fan it out the same two ways /__notify-internal does — the live
 * NotificationHub DO (open tabs) and Web Push (closed tabs, quiet-hours-gated).
 * Best-effort; delivery problems never throw back into the cron.
 */

import type { D1Database, DurableObjectNamespace } from "@cloudflare/workers-types";
import { fanoutWebPush } from "@/lib/push/fanout";
import { vapidFromEnv } from "@/lib/push/web-push";
import { shouldPushNow, isUrgentPushType } from "@/lib/push/quiet-hours";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { logger } from "@/lib/log";

const log = logger.child({ module: "push.delivery" });

export interface DeliverEnv {
  NOTIFICATION_HUB: DurableObjectNamespace;
  DB_CORE:  D1Database;
  DB_NOTIFS: D1Database;
  VAPID_PUBLIC_KEY?:  string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?:     string;
  ADMIN_ALERT_EMAIL?: string;
  // Native push (FCM HTTP v1) — present on the consumer worker. When unset,
  // maybeNativePush is a no-op (dispatchPushIfTokens self-gates on it).
  FCM_SERVICE_ACCOUNT_JSON?: string;
  /** Wrangler `ENVIRONMENT` var — gates dev-worker push suppression. */
  ENVIRONMENT?: string;
}

export interface DeliverNotification {
  id:        string;
  type:      string;
  title:     string;
  body?:     string | null;
  actionUrl?: string | null;
}

/** Web Push only — VAPID-gated + quiet-hours-gated. Exported so the HTTP
 *  /__notify-internal handler can share the exact same gating. */
export async function maybeWebPush(
  env: DeliverEnv,
  userId: string,
  n: DeliverNotification,
): Promise<void> {
  // Deployed dev worker must never push to real browsers — same guard as
  // email (trackedSend / sendQueuedEmail) and FCM (dispatchPushIfTokens).
  // fanoutWebPush re-checks, but bailing here also skips the quiet-hours
  // profile read. (Audit 2026-07-01 — the Web-Push twin of NOTIF-1.)
  if (suppressOutboundMessaging(env.ENVIRONMENT)) {
    log.info("web_push_suppressed_non_prod", { userId });
    return;
  }
  const vapid = vapidFromEnv(env);
  if (!vapid) return;

  if (!isUrgentPushType(n.type)) {
    const prof = await env.DB_CORE
      .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ preferred_timezone: string | null }>()
      .catch(() => null);
    if (!shouldPushNow(n.type, prof?.preferred_timezone ?? null)) return;
  }

  await fanoutWebPush(env.DB_NOTIFS, vapid, userId, {
    title: n.title,
    body:  n.body ?? undefined,
    url:   n.actionUrl ?? "/app",
    tag:   n.id,
  }, env.ENVIRONMENT);
}

/** Native push (FCM) only — FCM-gated + quiet-hours-gated. The consumer-side
 *  twin of the FCM dispatch the main worker's notify() does; without it,
 *  cron-originated notifications (digests, bill reminders, the daily summary)
 *  reach open tabs + web push but never a native device. Best-effort. */
export async function maybeNativePush(
  env: DeliverEnv,
  userId: string,
  n: DeliverNotification,
): Promise<void> {
  if (!env.FCM_SERVICE_ACCOUNT_JSON) return;

  if (!isUrgentPushType(n.type)) {
    const prof = await env.DB_CORE
      .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ preferred_timezone: string | null }>()
      .catch(() => null);
    if (!shouldPushNow(n.type, prof?.preferred_timezone ?? null)) return;
  }

  const { dispatchPushIfTokens, androidChannelForType } = await import("@/lib/notifications/push");
  await dispatchPushIfTokens(
    userId,
    {
      title:       n.title,
      body:        n.body ?? "",
      url:         n.actionUrl ?? "/app",
      data:        { type: n.type },
      channelId:   androidChannelForType(n.type),
      collapseKey: n.type,
    },
    env,
  );
}

/** Live DO broadcast (open tabs) + Web Push (closed tabs). For consumer-side
 *  callers that already wrote the notification row to DB_NOTIFS. */
export async function deliverNotification(
  env: DeliverEnv,
  userId: string,
  n: DeliverNotification,
): Promise<void> {
  // 1. Live broadcast to any open tab via the user's NotificationHub DO.
  try {
    const stub = env.NOTIFICATION_HUB.get(env.NOTIFICATION_HUB.idFromName(userId));
    await stub.fetch("https://do/push", {
      method:  "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        notification: {
          id: n.id, type: n.type, title: n.title,
          body: n.body ?? null, action_url: n.actionUrl ?? null,
        },
      }),
    });
  } catch {
    /* DO unavailable — push below still reaches closed tabs */
  }

  // 2. Web Push to closed tabs, and native push to registered devices. Both
  //    are independently best-effort + quiet-hours-gated; a failure in one must
  //    not block the other.
  await Promise.all([
    maybeWebPush(env, userId, n).catch(() => undefined),
    maybeNativePush(env, userId, n).catch(() => undefined),
  ]);
}
