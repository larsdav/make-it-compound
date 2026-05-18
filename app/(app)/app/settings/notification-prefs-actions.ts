"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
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

  // Merge into the existing JSONB so we don't lose any keys we don't know
  // about yet (forward-compat with future channels added by ops).
  const { data: current } = await supabase
    .from("profiles")
    .select("notification_prefs")
    .eq("id", user.id)
    .maybeSingle();
  const existing =
    current?.notification_prefs && typeof current.notification_prefs === "object" && !Array.isArray(current.notification_prefs)
      ? (current.notification_prefs as Record<string, unknown>)
      : {};

  const { error } = await supabase
    .from("profiles")
    .update({ notification_prefs: { ...existing, ...parsed.data } })
    .eq("id", user.id);
  if (error) return { error: error.message };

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
