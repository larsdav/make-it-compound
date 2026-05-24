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

import { getEnvAsync } from "@/lib/cf-context";
import type { Json, Notification, NotificationType } from "@/lib/types/db";
import { isFeatureEnabled } from "@/lib/features";
import { dispatchPushIfTokens } from "@/lib/notifications/push";

const RECENT_LIMIT = 50;

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  body?: string;
  actionUrl?: string;
  metadata?: Json;
}

/**
 * Insert-if-no-unread-duplicate. Replaces the Postgres `upsert_notification`
 * RPC with a TS-level check.
 */
export async function notify(input: NotifyInput): Promise<string | null> {
  try {
    const env = await getEnvAsync();

    const existing = await env.DB_CORE
      .prepare(
        `SELECT id FROM notifications
         WHERE user_id = ? AND type = ? AND read_at IS NULL AND dismissed_at IS NULL
         LIMIT 1`,
      )
      .bind(input.userId, input.type)
      .first<{ id: string }>();
    if (existing) return existing.id;

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    await env.DB_CORE
      .prepare(
        `INSERT INTO notifications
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

    // Live-push to any open WebSocket on the consumer worker's
    // NotificationHub DO. Fire-and-forget — a delivery hiccup falls back
    // to the next polled bell refresh.
    void pushToConsumer({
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
    }).catch((err) =>
      console.error("[notifications] push failed:", err instanceof Error ? err.message : err),
    );

    // Native push fan-out (FCM HTTP v1) — same fire-and-forget contract
    // as the WebSocket path. Gated by the `mobile_push_enabled` feature
    // flag so we can dark-launch infra (FCM credentials, device-token
    // registration) before flipping delivery on. No-ops when no device
    // tokens are registered (web-only users), so this is safe to call
    // for every notification once the flag is on.
    void (async () => {
      try {
        if (!(await isFeatureEnabled("mobile_push_enabled"))) return;
        await dispatchPushIfTokens(
          input.userId,
          {
            title: input.title,
            body:  input.body ?? "",
            url:   input.actionUrl ?? undefined,
            // Coalesce duplicates on-device by notification type so a
            // user with a phone offline for an hour doesn't see five
            // "Bill due" pushes when they reconnect.
            collapseKey: input.type,
          },
          env,
        );
      } catch (err) {
        console.error("[notifications] native push failed:", err instanceof Error ? err.message : err);
      }
    })();
    return id;
  } catch (err) {
    console.error("[notifications] threw:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * POST to the consumer worker so the NotificationHub DO can fan out to
 * any live WebSockets the user has open. Auth is the same shared secret
 * used by the cron jobs (`JOBS_TRIGGER_SECRET`).
 */
async function pushToConsumer(payload: { userId: string; notification: Notification }): Promise<void> {
  const consumerUrl = process.env.CONSUMER_WORKER_URL;
  const secret = process.env.JOBS_TRIGGER_SECRET;
  if (!consumerUrl || !secret) return; // not configured (dev), skip silently

  const res = await fetch(`${consumerUrl.replace(/\/$/, "")}/__notify-internal`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-jobs-secret": secret,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`push returned ${res.status}`);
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
  const { results } = await env.DB_CORE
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
  const row = await env.DB_CORE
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
      await env.DB_CORE
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE user_id = ? AND id = ? AND read_at IS NULL`,
        )
        .bind(now, userId, id)
        .run();
    } else {
      await env.DB_CORE
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE user_id = ? AND read_at IS NULL`,
        )
        .bind(now, userId)
        .run();
    }
    return { ok: true };
  } catch (err) {
    console.error("[notifications] markRead failed:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}

export async function dismiss(userId: string, id: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const now = new Date().toISOString();
  try {
    await env.DB_CORE
      .prepare(
        `UPDATE notifications SET dismissed_at = ?, read_at = ?
         WHERE user_id = ? AND id = ?`,
      )
      .bind(now, now, userId, id)
      .run();
    return { ok: true };
  } catch (err) {
    console.error("[notifications] dismiss failed:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}

/** Dismiss every notification for the user — clears the bell dropdown. */
export async function dismissAll(userId: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const now = new Date().toISOString();
  try {
    await env.DB_CORE
      .prepare(
        `UPDATE notifications SET dismissed_at = ?, read_at = COALESCE(read_at, ?)
         WHERE user_id = ? AND dismissed_at IS NULL`,
      )
      .bind(now, now, userId)
      .run();
    return { ok: true };
  } catch (err) {
    console.error("[notifications] dismissAll failed:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}
