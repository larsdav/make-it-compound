"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { invalidateCoachDirectoryCache } from "@/lib/coach/directory-cache";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.settings.actions" });

// Coerce empty -> undefined and auto-prepend https:// when a user types a bare
// host like "calendly.com/me". Prevents a scheme typo from crashing the form.
const optionalUrl = z.preprocess((v) => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return /^https?:\/\//i.test(t) ? t : `https://${t}`;
}, z.string().max(300).url("Enter a valid URL like https://calendly.com/you").optional());

const optionalText = (max: number) =>
  z.preprocess((v) => {
    if (typeof v !== "string") return undefined;
    const t = v.trim();
    return t ? t : undefined;
  }, z.string().max(max).optional());

const ProfileSchema = z.object({
  displayName: z.string().trim().min(2, "Display name must be at least 2 characters").max(120),
  shortBio:    optionalText(200),
  bio:         optionalText(4000),
  website:     optionalUrl,
  bookingUrl:  optionalUrl,
  specialties: optionalText(500), // comma-separated
});

export type ProfileFormState =
  | { ok: true }
  | { ok: false; formError?: string; fieldErrors?: Partial<Record<keyof z.infer<typeof ProfileSchema>, string>> }
  | null;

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

export async function updateCoachProfile(
  _prev: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  let coachId: string;
  try {
    coachId = await assertCoach();
  } catch {
    return { ok: false, formError: "You're not signed in as an approved coach." };
  }

  const parsed = ProfileSchema.safeParse({
    displayName: formData.get("displayName"),
    shortBio:    formData.get("shortBio"),
    bio:         formData.get("bio"),
    website:     formData.get("website"),
    bookingUrl:  formData.get("bookingUrl"),
    specialties: formData.get("specialties"),
  });
  if (!parsed.success) {
    const fieldErrors: NonNullable<Extract<ProfileFormState, { ok: false }>["fieldErrors"]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof z.infer<typeof ProfileSchema> | undefined;
      if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { ok: false, fieldErrors };
  }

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
      parsed.data.shortBio ?? null,
      parsed.data.bio ?? null,
      parsed.data.website ?? null,
      parsed.data.bookingUrl ?? null,
      JSON.stringify(specialties),
      coachId,
    )
    .run();
  if (!res.success) {
    log.error("update_coach_profile_failed", { coachId });
    return { ok: false, formError: "Save failed. Please try again." };
  }

  // Invalidate the shared directory cache — display_name, bio, specialties,
  // and booking_url all affect directory cards and must be visible immediately.
  await invalidateCoachDirectoryCache(env);
  revalidatePath("/coach/settings");
  return { ok: true };
}

export type ToggleAcceptingState = { ok: true } | { ok: false; error: string } | null;

export async function toggleAcceptingClients(
  _prev: ToggleAcceptingState,
  formData: FormData,
): Promise<ToggleAcceptingState> {
  let coachId: string;
  try {
    coachId = await assertCoach();
  } catch {
    return { ok: false, error: "You're not signed in as an approved coach." };
  }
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
  if (!res.success) {
    log.error("toggle_accepting_clients_failed", { coachId, accepting });
    return { ok: false, error: "Couldn't save — please try again." };
  }

  void auditAction({
    userId:       coachId,
    action:       "coach.accepting_clients_toggled",
    resourceType: "coach_subscription",
    resourceId:   coachId,
    success:      true,
    metadata:     { accepting },
  });
  // Toggling accepting-clients changes who appears in the shared directory cache.
  await invalidateCoachDirectoryCache(env);
  revalidatePath("/coach/settings");
  return { ok: true };
}
