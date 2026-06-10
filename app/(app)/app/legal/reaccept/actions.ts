"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { reacceptStaleLegalDocs } from "@/lib/legal/reaccept-write";

/**
 * Re-stamp the user's acceptance of every legal document that is now on a
 * newer version than the one they previously accepted. The durable write
 * (version/hash stamping, profile-cache bust, audit events) lives in
 * lib/legal/reaccept-write.ts, shared with the mobile mirror
 * POST /api/legal/reaccept.
 *
 * Server-side enforcement of the re-accept checkbox: the durable write only
 * happens when the client sends `accepted === true`, mirroring
 * acceptOnboardingTerms. No-op (redirect home) if nothing is actually stale.
 */
export async function reacceptLegal(input: { accepted: boolean; ua?: string | null }) {
  if (input?.accepted !== true) {
    return { error: "Please accept the updated terms to continue." };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  let ip: string | null = null;
  let ua: string | null = input.ua?.slice(0, 512) ?? null;
  try {
    const h = await headers();
    ip = h.get("cf-connecting-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
    if (!ua) ua = h.get("user-agent")?.slice(0, 512) ?? null;
  } catch { /* no request context — ip/ua fall back to null */ }

  const result = await reacceptStaleLegalDocs(user.id, { ip, ua, surface: "reaccept" });
  if (!result.ok) {
    return { error: GENERIC_ERRORS.fallback };
  }

  redirect("/app");
}
