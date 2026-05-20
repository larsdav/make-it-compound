/**
 * POST /api/coach-nudge/dismiss
 *
 * Permanently dismisses the dashboard coach nudge for the caller. No TTL —
 * once you've said "not interested", we don't ask again on this account.
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";

export async function POST() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  await env.KV_CACHE.put(`coach_nudge_dismissed:${user.id}`, "1");
  return NextResponse.json({ dismissed: true });
}
