"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";

/**
 * Known notification preference keys. We allow the JSONB column to store
 * additional fields (future channels), but the action only writes the
 * keys we recognise here — preventing a malicious client from injecting
 * arbitrary properties into the column.
 */
export type NotificationPrefs = {
  newsletter?:      boolean;
  product_updates?: boolean;
  inapp_plaid?:     boolean;
  inapp_activity?:  boolean;
};

const PrefsSchema = z.object({
  newsletter:      z.boolean().optional(),
  product_updates: z.boolean().optional(),
  inapp_plaid:     z.boolean().optional(),
  inapp_activity:  z.boolean().optional(),
}).strict();

export async function updateNotificationPrefs(
  input: NotificationPrefs,
): Promise<{ ok?: true; error?: string }> {
  const parsed = PrefsSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid preferences." };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Unauthorized" };

  // Merge into the existing prefs (TEXT-as-JSON in SQLite) so we don't lose
  // any forward-compat keys added by ops.
  const env = await getEnvAsync();
  const current = await env.DB_CORE
    .prepare("SELECT notification_prefs FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ notification_prefs: string }>();
  let existing: Record<string, unknown> = {};
  if (current?.notification_prefs) {
    try {
      const parsedExisting = JSON.parse(current.notification_prefs);
      if (parsedExisting && typeof parsedExisting === "object" && !Array.isArray(parsedExisting)) {
        existing = parsedExisting as Record<string, unknown>;
      }
    } catch { /* fall through with empty object */ }
  }

  try {
    await env.DB_CORE
      .prepare(
        "UPDATE profiles SET notification_prefs = ?, " +
        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
      )
      .bind(JSON.stringify({ ...existing, ...parsed.data }), user.id)
      .run();
  } catch (err) {
    return { error: err instanceof Error ? err.message : "update failed" };
  }

  void auditAction({
    userId:       user.id,
    action:       "settings.update",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { kind: "notification_prefs", changes: parsed.data },
  });
  revalidatePath("/app/settings");
  return { ok: true };
}
