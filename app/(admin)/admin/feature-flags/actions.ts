"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { invalidateFeatureFlagCache } from "@/lib/features";
import { auditAction } from "@/lib/audit";

async function assertAdmin(): Promise<string> {
  const supabase  = await createClient();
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

export async function toggleFeatureFlag(formData: FormData): Promise<void> {
  const actorId = await assertAdmin();
  const key     = String(formData.get("key") ?? "");
  const enabled = formData.get("enabled") === "true";
  if (!key) throw new Error("Missing flag key");

  const admin = createAdminClient();
  const { error } = await admin
    .from("feature_flags")
    .update({ enabled })
    .eq("key", key);

  if (error) throw new Error(`Toggle failed: ${error.message}`);

  invalidateFeatureFlagCache();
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

  const admin = createAdminClient();
  const { error } = await admin
    .from("feature_flags")
    .insert({ key, description, enabled });
  if (error) throw new Error(`Create failed: ${error.message}`);

  invalidateFeatureFlagCache();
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

  const admin = createAdminClient();
  const { error } = await admin.from("feature_flags").delete().eq("key", key);
  if (error) throw new Error(`Delete failed: ${error.message}`);

  invalidateFeatureFlagCache();
  void auditAction({
    userId:       actorId,
    action:       "admin.feature_flag.delete",
    resourceType: "feature_flag",
    resourceId:   key,
    success:      true,
  });
  revalidatePath("/admin/feature-flags");
}
