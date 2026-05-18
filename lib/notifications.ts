/**
 * In-app notifications — server-side API.
 *
 * Public-facing surface:
 *   • notify(...)                    Idempotent insert. Skips when an unread
 *                                    notification of the same type already
 *                                    exists for the user so retrying webhooks
 *                                    don't stack five identical alerts.
 *   • listNotifications(userId)      Recent rows (capped) for the bell.
 *   • countUnread(userId)            Just the badge number.
 *   • markRead(userId, id?)          One row, or all (when id is null).
 *   • dismiss(userId, id)            Soft delete from the bell.
 *
 * RLS already protects reads via auth.uid(); these helpers go through the
 * service-role admin client so writes succeed without an INSERT policy and
 * with the same row-ownership filtering applied explicitly.
 *
 * Notifications are streamed over Supabase Realtime (migration 0032). The
 * NotificationsBell client component listens for inserts/updates filtered
 * by `user_id=eq.<self>` so the badge updates the moment a notification
 * lands without a router.refresh().
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type { Json, Notification, NotificationType } from "@/supabase/types";

const RECENT_LIMIT = 50;

export interface NotifyInput {
  userId:     string;
  type:       NotificationType;
  title:      string;
  body?:      string;
  actionUrl?: string;
  metadata?:  Json;
}

/**
 * Create an in-app notification for a user. Idempotent on
 * `(user_id, type)` while the existing row is still unread + undismissed —
 * see `upsert_notification` in migration 0032 for the SQL.
 *
 * Returns the notification id whether newly inserted or pre-existing.
 * Fire-and-forget at every call site — write failures log but don't throw.
 */
export async function notify(input: NotifyInput): Promise<string | null> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("upsert_notification", {
      p_user_id:    input.userId,
      p_type:       input.type,
      p_title:      input.title,
      p_body:       input.body       ?? null,
      p_action_url: input.actionUrl  ?? null,
      p_metadata:   input.metadata   ?? null,
    });
    if (error) {
      console.error("[notifications] insert failed:", error.message);
      return null;
    }
    return (data as unknown as string) ?? null;
  } catch (err) {
    console.error("[notifications] threw:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function listNotifications(userId: string): Promise<Notification[]> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("notifications")
    .select("id, user_id, type, title, body, action_url, metadata, read_at, dismissed_at, created_at")
    .eq("user_id", userId)
    .is("dismissed_at", null)
    .order("created_at", { ascending: false })
    .limit(RECENT_LIMIT);
  return (data ?? []) as Notification[];
}

export async function countUnread(userId: string): Promise<number> {
  const admin = createAdminClient();
  const { count } = await admin
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .is("read_at", null)
    .is("dismissed_at", null);
  return count ?? 0;
}

/**
 * @param userId   Owner id — every update is double-scoped to this so a
 *                 future bug in id-resolution can't accidentally widen.
 * @param id       When provided, mark just that one. When null/undefined,
 *                 mark ALL unread notifications for the user.
 */
export async function markRead(userId: string, id?: string): Promise<{ ok: boolean }> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  let query = admin
    .from("notifications")
    .update({ read_at: now })
    .eq("user_id", userId)
    .is("read_at", null);
  if (id) query = query.eq("id", id);
  const { error } = await query;
  if (error) {
    console.error("[notifications] markRead failed:", error.message);
    return { ok: false };
  }
  return { ok: true };
}

export async function dismiss(userId: string, id: string): Promise<{ ok: boolean }> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const { error } = await admin
    .from("notifications")
    .update({ dismissed_at: now, read_at: now })
    .eq("user_id", userId)
    .eq("id", id);
  if (error) {
    console.error("[notifications] dismiss failed:", error.message);
    return { ok: false };
  }
  return { ok: true };
}
