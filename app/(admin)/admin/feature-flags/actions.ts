"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { invalidateFeatureFlagCache } from "@/lib/features";
import { auditAction } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";

async function assertAdmin(): Promise<string> {
  const supabase  = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail || user.email?.toLowerCase() !== adminEmail) {
    throw new Error("Unauthorized");
  }

  const env = await getEnvAsync();
  const profile = await env.DB_CORE.prepare(
    "SELECT role FROM profiles WHERE id = ? LIMIT 1",
  )
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") throw new Error("Unauthorized");

  return user.id;
}

export async function toggleFeatureFlag(formData: FormData): Promise<void> {
  const actorId = await assertAdmin();
  const key     = String(formData.get("key") ?? "");
  const enabled = formData.get("enabled") === "true";
  if (!key) throw new Error("Missing flag key");

  const env = await getEnvAsync();
  const res = await env.DB_CORE.prepare(
    `UPDATE feature_flags
     SET enabled = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE key = ?`,
  )
    .bind(enabled ? 1 : 0, key)
    .run();
  if (!res.success) throw new Error("Toggle failed");

  await invalidateFeatureFlagCache();
  void auditAction({
    userId:       actorId,
    action:       "admin.feature_flag.toggle",
    resourceType: "feature_flag",
    resourceId:   key,
    success:      true,
    metadata:     { enabled },
  });
  revalidatePath("/admin/feature-flags");
  revalidatePath("/admin");
}

export async function createFeatureFlag(formData: FormData): Promise<void> {
  const actorId = await assertAdmin();
  const key         = String(formData.get("key") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim() || null;
  const enabled     = formData.get("enabled") === "on";

  if (!/^[a-z][a-z0-9_]{2,63}$/.test(key)) {
    throw new Error("Key must be 3-64 chars, lowercase letters/digits/underscores, starting with a letter.");
  }

  const env = await getEnvAsync();
  const res = await env.DB_CORE.prepare(
    `INSERT INTO feature_flags (key, enabled, description, enabled_for_user_ids)
     VALUES (?, ?, ?, '[]')`,
  )
    .bind(key, enabled ? 1 : 0, description)
    .run();
  if (!res.success) throw new Error("Create failed");

  await invalidateFeatureFlagCache();
  void auditAction({
    userId:       actorId,
    action:       "admin.feature_flag.create",
    resourceType: "feature_flag",
    resourceId:   key,
    success:      true,
    metadata:     { enabled, description },
  });
  revalidatePath("/admin/feature-flags");
}

export async function deleteFeatureFlag(formData: FormData): Promise<void> {
  const actorId = await assertAdmin();
  const key = String(formData.get("key") ?? "");
  if (!key) throw new Error("Missing flag key");

  const env = await getEnvAsync();
  const res = await env.DB_CORE.prepare("DELETE FROM feature_flags WHERE key = ?")
    .bind(key)
    .run();
  if (!res.success) throw new Error("Delete failed");

  await invalidateFeatureFlagCache();
  void auditAction({
    userId:       actorId,
    action:       "admin.feature_flag.delete",
    resourceType: "feature_flag",
    resourceId:   key,
    success:      true,
  });
  revalidatePath("/admin/feature-flags");
}
