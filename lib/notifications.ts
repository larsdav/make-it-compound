/**
 * In-app notifications â€” D1 edition.
 *
 * Server-side surface:
 *   â€¢ notify(...)                Idempotent: skips when an unread notification
 *                                of the same type already exists for the user.
 *   â€¢ listNotifications(userId)  Recent rows (capped) for the bell.
 *   â€¢ countUnread(userId)        Badge number.
 *   â€¢ markRead(userId, id?)      One row or all.
 *   â€¢ dismiss(userId, id)        Soft delete.
 *
 * Lives in `compound-core` D1. Each helper double-scopes by user_id so a
 * future bug in id resolution can never widen access.
 */

import { getEnvAsync } from "@/lib/cf-context";
import type { Json, Notification, NotificationType } from "@/lib/types/db";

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
    return id;
  } catch (err) {
    console.error("[notifications] threw:", err instanceof Error ? err.message : err);
    return null;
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
