"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { revokeOrphanedPlaidItems } from "@/lib/plaid/revoke";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";

/**
 * Step-up MFA gate for the destructive admin actions below — same
 * recently-verified-TOTP proof the user-facing destructive actions use
 * (lib/mfa/step-up.ts). `assertAdmin` proves WHO the caller is; this proves
 * the session at the keyboard passed MFA in the last few minutes, so a
 * wandered-off admin laptop can't revoke live Plaid items. On a miss the
 * server action redirects to /auth/mfa with a return path (the documented
 * server-action pattern: throw redirect()).
 */
async function requireAdminStepUp(actorId: string): Promise<void> {
  const stepUp = await requireRecentMfa({ returnTo: "/admin/orphaned-items", userId: actorId });
  if (!stepUp.ok) {
    redirect(stepUp.redirectTo ?? "/auth/mfa?reason=stepup");
  }
}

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
  await requireAdminStepUp(actorId);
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
  // Dismissing suppresses future orphan alerts for the user (a wrong dismiss
  // leaves Plaid billing unwatched) — gate it like its destructive sibling.
  await requireAdminStepUp(actorId);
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
