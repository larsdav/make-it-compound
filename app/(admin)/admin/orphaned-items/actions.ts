"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { revokeOrphanedPlaidItems } from "@/lib/plaid/revoke";
import { auditAction } from "@/lib/audit";

async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail || user.email?.toLowerCase() !== adminEmail) {
    throw new Error("Unauthorized");
  }

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") throw new Error("Unauthorized");

  return user.id;
}

/**
 * Manual revocation — admin confirms one or more orphans. Revokes ONLY the
 * Items flagged orphaned for this user (never their healthy, still-syncing
 * banks — that was the 2026-06-17 incident), then marks every unresolved
 * orphan row for the user as resolved with the chosen resolution tag.
 */
export async function revokeOrphan(formData: FormData): Promise<void> {
  const actorId = await assertAdmin();
  const userId  = String(formData.get("userId") ?? "");
  if (!userId) throw new Error("Missing userId");

  const result = await revokeOrphanedPlaidItems(userId, "admin_orphan_cleanup");

  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_orphaned_items
       SET resolved_at = ?, resolution = 'revoked'
       WHERE user_id = ? AND resolved_at IS NULL`,
    )
    .bind(new Date().toISOString(), userId)
    .run();

  void auditAction({
    userId:       actorId,
    action:       "admin.plaid_orphan.resolve",
    resourceType: "plaid_orphaned_item",
    resourceId:   userId,
    success:      true,
    metadata:     { resolution: "revoked", ...result },
  });
  revalidatePath("/admin/orphaned-items");
  revalidatePath("/admin");
}

/** Dismiss without revoking — the user is likely about to resubscribe. */
export async function dismissOrphan(formData: FormData): Promise<void> {
  const actorId = await assertAdmin();
  const userId  = String(formData.get("userId") ?? "");
  if (!userId) throw new Error("Missing userId");

  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_orphaned_items
       SET resolved_at = ?, resolution = 'dismissed'
       WHERE user_id = ? AND resolved_at IS NULL`,
    )
    .bind(new Date().toISOString(), userId)
    .run();

  void auditAction({
    userId:       actorId,
    action:       "admin.plaid_orphan.resolve",
    resourceType: "plaid_orphaned_item",
    resourceId:   userId,
    success:      true,
    metadata:     { resolution: "dismissed" },
  });
  revalidatePath("/admin/orphaned-items");
  revalidatePath("/admin");
}
