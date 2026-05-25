"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";

const ProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(120),
  shortBio:    z.string().trim().max(200).optional(),
  bio:         z.string().trim().max(4000).optional(),
  website:     z.string().trim().max(300).optional(),
  bookingUrl:  z.string().trim().max(300).url().optional().or(z.literal("")),
  specialties: z.string().trim().max(500).optional(), // comma-separated
});

async function assertCoach(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ application_status: string }>();
  if (!profile || profile.application_status !== "approved") throw new Error("Unauthorized");
  return user.id;
}

export async function updateCoachProfile(formData: FormData): Promise<void> {
  const coachId = await assertCoach();
  const parsed  = ProfileSchema.safeParse({
    displayName: formData.get("displayName"),
    shortBio:    formData.get("shortBio"),
    bio:         formData.get("bio"),
    website:     formData.get("website"),
    bookingUrl:  formData.get("bookingUrl"),
    specialties: formData.get("specialties"),
  });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid input");

  const specialties = (parsed.data.specialties ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);

  const env = await getEnvAsync();
  const res = await env.DB_CORE
    .prepare(
      `UPDATE coach_profiles SET
         display_name = ?,
         short_bio    = ?,
         bio          = ?,
         website      = ?,
         booking_url  = ?,
         specialties  = ?,
         updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(
      parsed.data.displayName,
      parsed.data.shortBio?.trim() || null,
      parsed.data.bio?.trim() || null,
      parsed.data.website?.trim() || null,
      parsed.data.bookingUrl?.trim() || null,
      JSON.stringify(specialties),
      coachId,
    )
    .run();
  if (!res.success) throw new Error("update failed");

  revalidatePath("/coach/settings");
}

export async function toggleAcceptingClients(formData: FormData): Promise<void> {
  const coachId   = await assertCoach();
  const accepting = formData.get("accepting") === "true";

  const env = await getEnvAsync();
  const res = await env.DB_CORE
    .prepare(
      `UPDATE coach_profiles SET
         is_accepting_clients = ?,
         updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(accepting ? 1 : 0, coachId)
    .run();
  if (!res.success) throw new Error("update failed");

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
