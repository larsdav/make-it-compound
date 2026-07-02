"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/auth/admin";
import { encryptNote } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { invalidateProfileCache } from "@/lib/subscription";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { flushBookmark } from "@/lib/db/server-session";
import { getDbs } from "./shared";

// ── Coaching Notes (admin only) ───────────────────────────────────────────────

export async function updateCoachingNotes(clientId: string, notes: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid id" };
  if (!z.string().max(10000).safeParse(notes).success) return { error: "Notes too long" };

  const user = await requireRequestUser();
  const { core } = await getDbs();

  const profile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") return { error: "Unauthorized" };

  const stored = notes ? encryptNote(notes) : null;

  try {
    await core
      .prepare("UPDATE profiles SET coaching_notes = ? WHERE id = ?")
      .bind(stored, clientId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath(`/admin/clients/${clientId}`);
  return {};
}

// ── Admin: client management ──────────────────────────────────────────────────

async function requireAdmin() {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  const profile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  // Defense-in-depth: role='admin' alone is not enough — the email must
  // also match the single configured ADMIN_EMAIL. Mirrors the page-level
  // gating in /admin/* layouts so the API surface can't be reached by any
  // future or accidental "admin" role assignment.
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  const userEmail  = user.email?.toLowerCase();
  if (profile?.role !== "admin" || !adminEmail || userEmail !== adminEmail) {
    throw new Error("Forbidden");
  }
  return { user };
}

const adminClientSchema = z.object({
  full_name: z.string().max(100).optional(),
  status: z.enum(["active", "invited", "paused"]).optional(),
  household_size: z.coerce.number().int().min(1).max(20).nullable().optional(),
  monthly_income_cents: z.coerce.number().int().min(0).max(100_000_00).nullable().optional(),
});

export async function adminUpdateClient(
  clientId: string,
  input: {
    full_name?: string;
    status?: "active" | "invited" | "paused";
    household_size?: number | null;
    monthly_income_cents?: number | null;
  }
) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid client id" };
  const parsed = adminClientSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };

  const { user: adminUser } = await requireAdmin();
  const { core, env } = await getDbs();

  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.full_name !== undefined) { sets.push("full_name = ?"); params.push(input.full_name || null); }
  if (input.status !== undefined)    { sets.push("status = ?");    params.push(input.status); }
  if (input.household_size !== undefined) { sets.push("household_size = ?"); params.push(input.household_size); }
  if (input.monthly_income_cents !== undefined) { sets.push("monthly_income_cents = ?"); params.push(input.monthly_income_cents); }
  if (sets.length === 0) return {};
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  try {
    await core
      .prepare(`UPDATE profiles SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, clientId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // full_name is a cached profile column — bust the edited client's cache.
  await invalidateProfileCache(env.KV_CACHE, clientId);

  void auditAction({ userId: adminUser.id, action: "admin.update_client", resourceType: "user", resourceId: clientId, success: true });
  await flushBookmark(core);
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin");
  return {};
}

export async function adminDeleteClient(clientId: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid client id" };

  const { user: adminUser } = await requireAdmin();
  const admin = createAdminClient();

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { stage: "initiated" } });

  // deleteUser destroys the auth user AND all their sessions/refresh tokens —
  // no separate signOut needed. (The admin.signOut(clientId) call that used to
  // sit here passed a user id where a JWT belongs and always 401'd.)
  const { error } = await admin.auth.admin.deleteUser(clientId);
  if (error) {
    void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { error: "deleteUser failed" } });
    return { error: toUserMessage(error) };
  }

  // Cascade deletes happen at the Supabase Auth level. D1 rows for this user
  // are removed by the FK cascade-on-delete declared in schema/core.sql when
  // we delete from profiles. Do that explicitly here so the D1 state matches.
  try {
    const { core } = await getDbs();
    await core.prepare("DELETE FROM profiles WHERE id = ?").bind(clientId).run();
  } catch {
    /* non-fatal — admin can hand-clean */
  }

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: true });
  revalidatePath("/admin");
  return {};
}
