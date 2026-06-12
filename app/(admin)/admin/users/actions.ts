"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { setAiOptOut } from "@/lib/ai/opt-out";
import { auditAction } from "@/lib/audit";

async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail || user.email?.toLowerCase() !== adminEmail) throw new Error("Unauthorized");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") throw new Error("Unauthorized");

  return user.id;
}

/**
 * Toggle a user's AI-processing opt-out (Privacy Policy §9). Admin-only —
 * the policy promises an emailed request flow, and this is how it is
 * honored. Enforcement: lib/ai/opt-out.ts gates documented in
 * specs/ai-features.md.
 */
export async function adminSetAiOptOut(
  userId: string,
  optedOut: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let adminId: string;
  try {
    adminId = await assertAdmin();
  } catch {
    return { ok: false, error: "Unauthorized" };
  }

  const env = await getEnvAsync();
  await setAiOptOut(userId, optedOut, env);

  await auditAction({
    userId:       adminId,
    action:       "admin.ai_opt_out.toggle",
    resourceType: "profile",
    resourceId:   userId,
    success:      true,
    metadata:     { targetUserId: userId, optedOut },
  });

  revalidatePath("/admin/users");
  return { ok: true };
}
