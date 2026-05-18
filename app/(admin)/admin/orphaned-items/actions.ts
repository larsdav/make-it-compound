"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { revokeAllUserPlaidItems } from "@/lib/plaid/revoke";
import { auditAction } from "@/lib/audit";

async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail || user.email?.toLowerCase() !== adminEmail) {
    throw new Error("Unauthorized");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.role !== "admin") throw new Error("Unauthorized");

  return user.id;
}

/**
 * Manual revocation — admin confirms one or more orphans. Calls the shared
 * revoke helper, then marks every unresolved orphan row for the user as
 * resolved with the chosen resolution tag.
 */
export async function revokeOrphan(formData: FormData): Promise<void> {
  const actorId = await assertAdmin();
  const userId  = String(formData.get("userId") ?? "");
  if (!userId) throw new Error("Missing userId");

  const result = await revokeAllUserPlaidItems(userId, "admin_orphan_cleanup");

  const admin = createAdminClient();
  await admin
    .from("plaid_orphaned_items")
    .update({ resolved_at: new Date().toISOString(), resolution: "revoked" })
    .eq("user_id", userId)
    .is("resolved_at", null);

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

  const admin = createAdminClient();
  await admin
    .from("plaid_orphaned_items")
    .update({ resolved_at: new Date().toISOString(), resolution: "dismissed" })
    .eq("user_id", userId)
    .is("resolved_at", null);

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
