"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
import { setAiOptOut } from "@/lib/ai/opt-out";
import { grantComp, revokeComp } from "@/lib/billing/comp";
import { auditAction } from "@/lib/audit";

async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const env = await getEnvAsync();
  if (!(await isPlatformAdmin(user, env))) throw new Error("Unauthorized");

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

/**
 * Grant or revoke a comp (complimentary) subscription — full app access +
 * Compound Plus with no Paddle subscription, until revoked. Admin-only.
 *
 * This is the ONLY supported way to comp an account; hand-editing the
 * `subscriptions` row is what migration 0148 + lib/billing/comp.ts replaced.
 * Behavior + invariants: specs/subscriptions-and-billing.md §Comp grants.
 *
 * Comping a household OWNER covers the whole household through the existing
 * household bundle — prefer that over comping members individually.
 */
export async function adminSetComp(
  userId: string,
  comped: boolean,
  reason?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let adminId: string;
  try {
    adminId = await assertAdmin();
  } catch {
    return { ok: false, error: "Unauthorized" };
  }

  const env = await getEnvAsync();
  const result = comped
    ? await grantComp(env, { userId, reason: reason ?? "", adminId })
    : await revokeComp(env, { userId, adminId });

  // Audited on both outcomes — a REFUSED comp attempt (e.g. the target has a
  // live Paddle subscription) is exactly the kind of thing worth a record.
  await auditAction({
    userId:       adminId,
    action:       comped ? "admin.comp.grant" : "admin.comp.revoke",
    resourceType: "subscription",
    resourceId:   userId,
    success:      result.ok,
    metadata:     result.ok
      ? { targetUserId: userId, reason: reason ?? null }
      : { targetUserId: userId, reason: reason ?? null, failureCode: result.code },
  });

  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath("/admin/users");
  revalidatePath("/admin/subscriptions");
  return { ok: true };
}
