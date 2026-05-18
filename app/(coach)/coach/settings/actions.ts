"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { auditAction } from "@/lib/audit";

const ProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(120),
  bio:         z.string().trim().max(4000).optional(),
  website:     z.string().trim().max(300).optional(),
  specialties: z.string().trim().max(500).optional(), // comma-separated
});

async function assertCoach(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("coach_profiles")
    .select("application_status")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile || profile.application_status !== "approved") throw new Error("Unauthorized");
  return user.id;
}

export async function updateCoachProfile(formData: FormData): Promise<void> {
  const coachId = await assertCoach();
  const parsed  = ProfileSchema.safeParse({
    displayName: formData.get("displayName"),
    bio:         formData.get("bio"),
    website:     formData.get("website"),
    specialties: formData.get("specialties"),
  });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid input");

  const specialties = (parsed.data.specialties ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);

  const admin = createAdminClient();
  const { error } = await admin
    .from("coach_profiles")
    .update({
      display_name: parsed.data.displayName,
      bio:          parsed.data.bio?.trim() || null,
      website:      parsed.data.website?.trim() || null,
      specialties,
    })
    .eq("id", coachId);
  if (error) throw new Error(error.message);

  revalidatePath("/coach/settings");
}

export async function toggleAcceptingClients(formData: FormData): Promise<void> {
  const coachId   = await assertCoach();
  const accepting = formData.get("accepting") === "true";

  const admin = createAdminClient();
  const { error } = await admin
    .from("coach_profiles")
    .update({ is_accepting_clients: accepting })
    .eq("id", coachId);
  if (error) throw new Error(error.message);

  void auditAction({
    userId:       coachId,
    action:       "coach.accepting_clients_toggled",
    resourceType: "coach_subscription",
    resourceId:   coachId,
    success:      true,
    metadata:     { accepting },
  });
  revalidatePath("/coach/settings");
}
