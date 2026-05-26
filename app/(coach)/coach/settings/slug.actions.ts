"use server";

/**
 * Server actions for coach public-slug claim/release.
 *
 * Gated to authenticated coaches only. Rate-limited at the IP level
 * (5 claim attempts/hour) so a coach can't brute-force the slug
 * uniqueness namespace.
 */

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { claimSlug as claim, releaseSlug as release } from "@/lib/coach/slug";
import { rateLimit } from "@/lib/rate-limit";
import { auditAction } from "@/lib/audit";

type Result = { ok: true; slug?: string } | { ok: false; error: string };

async function getCoachOrFail(): Promise<{ ok: true; coachId: string } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") {
    return { ok: false, error: "Coach access required" };
  }
  return { ok: true, coachId: user.id };
}

export async function claimSlug(rawSlug: string): Promise<Result> {
  const auth = await getCoachOrFail();
  if (!auth.ok) return auth;

  // Rate-limit per IP to discourage slug-squatting / enumeration.
  const ip = (await headers()).get("cf-connecting-ip") ?? "unknown";
  const rl = rateLimit(`coach-slug:${ip}`, 5, 60 * 60 * 1000);
  if (!rl.allowed) return { ok: false, error: "Too many attempts — wait an hour and try again" };

  const res = await claim(auth.coachId, rawSlug);
  if (!res.ok) return { ok: false, error: res.error ?? "Could not claim slug" };

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.slug.claimed",
    resourceType: "coach_profile",
    resourceId:   auth.coachId,
    success:      true,
    metadata:     { slug: res.slug ?? null },
  });

  revalidatePath("/coach/settings");
  return { ok: true, slug: res.slug };
}

export async function releaseSlug(): Promise<Result> {
  const auth = await getCoachOrFail();
  if (!auth.ok) return auth;

  await release(auth.coachId);
  void auditAction({
    userId:       auth.coachId,
    action:       "coach.slug.released",
    resourceType: "coach_profile",
    resourceId:   auth.coachId,
    success:      true,
  });
  revalidatePath("/coach/settings");
  return { ok: true };
}
