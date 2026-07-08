/**
 * In-app notifications — D1 edition.
 *
 * Server-side surface:
 *   • notify(...)                Idempotent: skips when an unread notification
 *                                of the same type already exists for the user.
 *   • listNotifications(userId)  Recent rows (capped) for the bell.
 *   • countUnread(userId)        Badge number.
 *   • markRead(userId, id?)      One row or all.
 *   • dismiss(userId, id)        Soft delete.
 *
 * Lives in `compound-core` D1. Each helper double-scopes by user_id so a
 * future bug in id resolution can never widen access.
 */

import { getEnvAsync, waitUntil } from "@/lib/cf-context";
import type { CompoundEnv } from "@/lib/db/env";
import type { Json, Notification, NotificationType } from "@/lib/types/db";
import { androidChannelForType, dispatchPushIfTokens } from "@/lib/notifications/push";
import { getNotificationPrefs, gateForNotificationType } from "@/lib/notification-prefs";
import { logger } from "@/lib/log";

const log = logger.child({ module: "notifications" });

const RECENT_LIMIT = 50;

let warnedMissingConsumerConfig = false;

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  body?: string;
  actionUrl?: string;
  metadata?: Json;
  /**
   * Deterministic id for once-ever dedup, scoped however the caller wants
   * (e.g. per-(user, month)). When set, the row is keyed by this id and
   * inserted with INSERT OR IGNORE — so it fires at most once regardless of
   * whether an earlier copy was already read or dismissed. Without it,
   * dedup falls back to "skip if an unread+undismissed row of the same type
   * already exists", which lets a new copy reappear after the user clears
   * the first. Mirrors the `bill_due_<sha>` pattern in the bills cron.
   */
  dedupeId?: string;
}

/**
 * Cheap existence check for a deterministic-id notification, so callers can
 * skip expensive work (e.g. an AI narration) when the row would be deduped
 * away anyway. Same (user_id, id) lookup `notify` runs in deterministic mode.
 */
export async function notificationExists(userId: string, dedupeId: string, env?: CompoundEnv): Promise<boolean> {
  env ??= await getEnvAsync();
  const seen = await env.DB_NOTIFS
    .prepare(`SELECT 1 FROM notifications WHERE user_id = ? AND id = ? LIMIT 1`)
    .bind(userId, dedupeId)
    .first();
  return seen != null;
}

/**
 * Batched existence check: returns the subset of `dedupeIds` that already have
 * a notification row. Dedupe ids are globally unique (they hash in the target
 * user id), so a single `id IN (...)` query is equivalent to N per-user
 * `notificationExists` calls — used by the anomaly detector to avoid one query
 * per household member.
 */
export async function existingNotificationIds(
  dedupeIds: string[],
  env?: CompoundEnv,
): Promise<Set<string>> {
  if (dedupeIds.length === 0) return new Set();
  env ??= await getEnvAsync();
  const ph = dedupeIds.map(() => "?").join(",");
  const res = await env.DB_NOTIFS
    .prepare(`SELECT id FROM notifications WHERE id IN (${ph})`)
    .bind(...dedupeIds)
    .all<{ id: string }>();
  return new Set((res.results ?? []).map((r) => r.id));
}

/**
 * Insert-if-no-duplicate. Replaces the Postgres `upsert_notification` RPC
 * with a TS-level check. Two dedup modes — see `NotifyInput.dedupeId`.
 */
export async function notify(input: NotifyInput, env?: CompoundEnv): Promise<string | null> {
  try {
    // The web/request path resolves env from the OpenNext request context;
    // consumer-worker callers (Plaid sync → threshold alerts / reauth /
    // recurring-detected) have no such context and MUST pass `env` directly,
    // or getCloudflareContext throws and the notification is silently dropped
    // (the 2026-06-16 `notify_threw` incident).
    env ??= await getEnvAsync();

    // Honor the user's notification preferences. Bell categories the user has
    // muted (e.g. inapp_plaid_enabled = 0) are dropped before any write or
    // live-push. Always-on types (security `unusual_activity`, lifecycle,
    // billing) have a null gate and fall straight through. Fail-open: a prefs
    // read error returns the all-enabled defaults inside getNotificationPrefs,
    // so a transient D1 blip never suppresses a wanted alert.
    const gate = gateForNotificationType(input.type);
    if (gate) {
      const prefs = await getNotificationPrefs(env.DB_CORE, input.userId);
      if (!gate(prefs)) return null;
    }

    if (input.dedupeId) {
      // Deterministic-id mode: once-ever, survives read/dismiss.
      const seen = await env.DB_NOTIFS
        .prepare(`SELECT 1 FROM notifications WHERE user_id = ? AND id = ? LIMIT 1`)
        .bind(input.userId, input.dedupeId)
        .first();
      if (seen) return input.dedupeId;
    } else {
      // Unread-duplicate mode: skip only if a live copy of the same type exists.
      const existing = await env.DB_NOTIFS
        .prepare(
          `SELECT id FROM notifications
           WHERE user_id = ? AND type = ? AND read_at IS NULL AND dismissed_at IS NULL
           LIMIT 1`,
        )
        .bind(input.userId, input.type)
        .first<{ id: string }>();
      if (existing) return existing.id;
    }

    const id = input.dedupeId ?? crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const inserted = await env.DB_NOTIFS
      .prepare(
        `INSERT OR IGNORE INTO notifications
           (id, user_id, type, title, body, action_url, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        input.userId,
        input.type,
        input.title,
        input.body ?? null,
        input.actionUrl ?? null,
        input.metadata == null ? null : JSON.stringify(input.metadata),
      )
      .run();

    // Deterministic-id mode only: the SELECT-then-INSERT pair above races —
    // two concurrent notify() calls with the same dedupeId can BOTH miss the
    // existence check, but INSERT OR IGNORE lets exactly one row land. Gate
    // the fan-out on the insert actually writing (meta.changes) so the losing
    // call returns without double-dispatching the WebSocket + FCM push.
    // Unread-duplicate mode is deliberately untouched: its id is a fresh UUID,
    // so the insert always writes and both dispatches always run.
    if (input.dedupeId && inserted.meta?.changes === 0) return id;

    // Live-push to any open WebSocket on the consumer worker's
    // NotificationHub DO. Routed through ctx.waitUntil — on Workers a
    // bare `void promise` is killed at response teardown, which silently
    // dropped the push for nearly every notify() call.
    waitUntil(
      pushToConsumer({
        userId: input.userId,
        notification: {
          id,
          user_id: input.userId,
          type: input.type,
          title: input.title,
          body: input.body ?? null,
          action_url: input.actionUrl ?? null,
          metadata: input.metadata ?? null,
          read_at: null,
          dismissed_at: null,
          created_at: createdAt,
        },
      }, env).catch((err) =>
        log.error("push_failed", { userId: input.userId, type: input.type, err }),
      ),
    );

    // Native push fan-out (FCM HTTP v1) — same fire-and-forget contract
    // as the WebSocket path. MUST go through waitUntil for the exact reason
    // the WebSocket push above does: on Workers a bare `void promise` is
    // killed at response teardown, so a fire-and-forget IIFE silently dropped
    // native push for any caller that returned before it resolved. No-ops when
    // no device tokens are registered (web-only users).
    waitUntil(
      dispatchPushIfTokens(
        input.userId,
        {
          title: input.title,
          body:  input.body ?? "",
          url:   input.actionUrl ?? undefined,
          // The mobile client routes taps and labels its push analytics by
          // the server-stamped type (mobile/lib/push.ts).
          data:  { type: input.type },
          // Coalesce duplicates on-device by notification type so a
          // user with a phone offline for an hour doesn't see five
          // "Bill due" pushes when they reconnect.
          collapseKey: input.type,
          channelId:   androidChannelForType(input.type),
        },
        env,
      ).catch((err) => log.error("push_failed", { userId: input.userId, err })),
    );
    return id;
  } catch (err) {
    log.error("notify_threw", { userId: input.userId, type: input.type, err });
    return null;
  }
}

interface ConsumerBinding {
  fetch: (input: Request | string, init?: RequestInit) => Promise<Response>;
}

/**
 * Minimal structural shape of the NotificationHub Durable Object namespace.
 * Bound only on the CONSUMER worker (`wrangler.consumer.jsonc`), never on the
 * main worker — so its presence in `env` is exactly the signal that `notify()`
 * is already executing inside the consumer and can reach the DO in-process.
 */
interface NotificationHubNamespace {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => ConsumerBinding;
}

/**
 * POST to the consumer worker so the NotificationHub DO can fan out to
 * any live WebSockets the user has open. Auth is the same shared secret
 * used by the cron jobs (`JOBS_TRIGGER_SECRET`).
 *
 * Transport mirrors `lib/realtime.ts pushInvalidate`: prefer the CONSUMER
 * service binding (direct in-process RPC), fall back to a public-domain
 * fetch on `CONSUMER_WORKER_URL`. The binding is the correct path — the
 * public `consumer.makeitcompound.com` custom domain sits behind the
 * Cloudflare edge (Access/WAF), which returns a 403 to programmatic
 * server-to-server POSTs *before* they reach the worker (the worker itself
 * answers a bad secret with 404, never 403). Hitting the edge was the cause
 * of the "push returned 403" Sentry errors.
 */
async function pushToConsumer(payload: { userId: string; notification: Notification }, env?: CompoundEnv): Promise<void> {
  env ??= await getEnvAsync();

  // Direct DO call — taken only when notify() is ALREADY running on the consumer
  // worker (the only place NOTIFICATION_HUB is bound). There the HTTP hop to
  // `/__notify-internal` has no route: the consumer has no service binding to
  // itself and no CONSUMER_WORKER_URL, so the old code fell through to
  // `consumer_config_missing` and silently dropped the live WebSocket fan-out
  // for every notification created on the consumer (cron winback/monthly-report
  // + Plaid-sync budget/anomaly alerts). Calling the DO in-process — exactly
  // what handleInternalPush does after the HTTP auth check — closes that gap.
  const hub = (env as unknown as { NOTIFICATION_HUB?: NotificationHubNamespace }).NOTIFICATION_HUB;
  if (hub) {
    const stub = hub.get(hub.idFromName(payload.userId));
    const res = await stub.fetch("https://do/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notification: payload.notification }),
    });
    // Web Push to CLOSED browser tabs — the DO broadcast above only reaches
    // OPEN ones. The main worker gets this via the CONSUMER binding →
    // handleInternalPush → maybeWebPush; the direct-DO path (taken only ON the
    // consumer, where NOTIFICATION_HUB is bound) previously stopped at the DO,
    // so consumer-originated notify() calls (Plaid-sync budget/anomaly/reauth/
    // recurring alerts, the net-worth-milestone cron) never reached a
    // browser-push-opted-in web user with no tab open. Native FCM is dispatched
    // separately by notify(); this adds only the missing closed-tab web-push
    // channel. Runs regardless of the DO outcome (mirrors handleInternalPush —
    // closed-tab push shouldn't hinge on the open-tab broadcast). Best-effort,
    // VAPID- + dev-suppression-gated (never throws).
    await maybeConsumerWebPush(env, payload.userId, payload.notification);
    if (!res.ok && res.status !== 404) {
      throw new Error(`push returned ${res.status}`);
    }
    return;
  }

  const secret = env.JOBS_TRIGGER_SECRET;
  if (!secret) {
    // process.env was unreliable on Workers — we now read from the CF binding env.
    // Loud-once warn so a missing var is visible without spamming logs.
    if (!warnedMissingConsumerConfig) {
      warnedMissingConsumerConfig = true;
      log.warn("consumer_config_missing");
    }
    return;
  }

  const headers = {
    "content-type": "application/json",
    "x-jobs-secret": secret,
  };
  const body = JSON.stringify(payload);

  // Prefer the service binding — single in-process RPC into the consumer
  // worker, no DNS / TLS / edge hop (so no Access/WAF 403).
  const consumer = (env as unknown as { CONSUMER?: ConsumerBinding }).CONSUMER;
  if (consumer) {
    const res = await consumer.fetch("https://internal/__notify-internal", {
      method: "POST",
      headers,
      body,
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`push returned ${res.status}`);
    }
    return;
  }

  // Fallback: public fetch — for callers running before the binding is
  // deployed (or in tests with no env). Same payload, same auth header.
  const consumerUrl = env.CONSUMER_WORKER_URL;
  if (!consumerUrl) {
    if (!warnedMissingConsumerConfig) {
      warnedMissingConsumerConfig = true;
      log.warn("consumer_config_missing");
    }
    return;
  }
  const res = await fetch(`${consumerUrl.replace(/\/$/, "")}/__notify-internal`, {
    method: "POST",
    headers,
    body,
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`push returned ${res.status}`);
  }
}

/**
 * Web Push fan-out for notify() calls executing ON the consumer worker — the
 * `if (hub)` branch of pushToConsumer. That branch reaches OPEN tabs via the
 * NotificationHub DO but, unlike the main worker's handleInternalPush, used to
 * stop there — so consumer-originated notifications never reached CLOSED
 * browser tabs. This mirrors src/workers/push-delivery.maybeWebPush using the
 * lib-level primitives directly (so lib/ needn't import from src/workers/).
 * VAPID- and dev-suppression-gated — fanoutWebPush re-checks both, so an
 * unconfigured or non-prod worker is a silent no-op. Never throws: a push
 * problem must not bubble into the notify() write path.
 */
async function maybeConsumerWebPush(env: CompoundEnv, userId: string, n: Notification): Promise<void> {
  try {
    const { vapidFromEnv } = await import("@/lib/push/web-push");
    const { fanoutWebPush } = await import("@/lib/push/fanout");
    // The VAPID private key + subject and the ENVIRONMENT suppression var live
    // on the consumer runtime env but aren't declared on CompoundEnv (they're
    // consumer-only secrets); read them through a structural cast, the same
    // pattern pushToConsumer uses for NOTIFICATION_HUB.
    const penv = env as unknown as {
      VAPID_PUBLIC_KEY?: string;
      VAPID_PRIVATE_KEY?: string;
      VAPID_SUBJECT?: string;
      ADMIN_ALERT_EMAIL?: string;
      ENVIRONMENT?: string;
    };
    const vapid = vapidFromEnv(penv);
    if (!vapid) return;
    // Guard at the call site per the prod-guard convention (the established
    // idiom __tests__/conventions/prod-guard.test.ts enforces): a deployed
    // non-prod worker must never push to real browsers. fanoutWebPush
    // re-checks with the same value, so this is a visible, idempotent gate.
    const { suppressOutboundMessaging } = await import("@/lib/prod-guard");
    if (suppressOutboundMessaging(penv.ENVIRONMENT)) return;
    await fanoutWebPush(
      env.DB_NOTIFS,
      vapid,
      userId,
      { title: n.title, body: n.body ?? undefined, url: n.action_url ?? "/app", tag: n.id },
      penv.ENVIRONMENT,
    );
  } catch (err) {
    log.warn("consumer_web_push_failed", { userId, err });
  }
}

interface RawNotification {
  id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  action_url: string | null;
  metadata: string | null;
  read_at: string | null;
  dismissed_at: string | null;
  created_at: string;
}

function hydrate(r: RawNotification): Notification {
  let metadata: Json | null = null;
  if (r.metadata) {
    try { metadata = JSON.parse(r.metadata) as Json; } catch { metadata = null; }
  }
  return { ...r, metadata };
}

export async function listNotifications(userId: string): Promise<Notification[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_NOTIFS
    .prepare(
      `SELECT id, user_id, type, title, body, action_url, metadata,
              read_at, dismissed_at, created_at
       FROM notifications
       WHERE user_id = ? AND dismissed_at IS NULL
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(userId, RECENT_LIMIT)
    .all<RawNotification>();
  return (results ?? []).map(hydrate);
}

export async function countUnread(userId: string): Promise<number> {
  const env = await getEnvAsync();
  const row = await env.DB_NOTIFS
    .prepare(
      `SELECT COUNT(*) AS n FROM notifications
       WHERE user_id = ? AND read_at IS NULL AND dismissed_at IS NULL`,
    )
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function markRead(userId: string, id?: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const now = new Date().toISOString();
  try {
    if (id) {
      await env.DB_NOTIFS
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE user_id = ? AND id = ? AND read_at IS NULL`,
        )
        .bind(now, userId, id)
        .run();
    } else {
      await env.DB_NOTIFS
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE user_id = ? AND read_at IS NULL`,
        )
        .bind(now, userId)
        .run();
    }
    return { ok: true };
  } catch (err) {
    log.error("mark_read_failed", { userId, notificationId: id, err });
    return { ok: false };
  }
}

export async function dismiss(userId: string, id: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const now = new Date().toISOString();
  try {
    await env.DB_NOTIFS
      .prepare(
        `UPDATE notifications SET dismissed_at = ?, read_at = ?
         WHERE user_id = ? AND id = ?`,
      )
      .bind(now, now, userId, id)
      .run();
    return { ok: true };
  } catch (err) {
    log.error("dismiss_failed", { userId, notificationId: id, err });
    return { ok: false };
  }
}

/** Dismiss every notification for the user — clears the bell dropdown. */
export async function dismissAll(userId: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const now = new Date().toISOString();
  try {
    await env.DB_NOTIFS
      .prepare(
        `UPDATE notifications SET dismissed_at = ?, read_at = COALESCE(read_at, ?)
         WHERE user_id = ? AND dismissed_at IS NULL`,
      )
      .bind(now, now, userId)
      .run();
    return { ok: true };
  } catch (err) {
    log.error("dismiss_all_failed", { userId, err });
    return { ok: false };
  }
}
