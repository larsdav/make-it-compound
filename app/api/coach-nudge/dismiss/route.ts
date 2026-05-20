/**
 * POST /api/coach-nudge/dismiss
 *
 * Permanently dismisses the dashboard coach nudge for the caller. No TTL —
 * once you've said "not interested", we don't ask again on this account.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  await env.KV_CACHE.put(`coach_nudge_dismissed:${user.id}`, "1");
  return NextResponse.json({ dismissed: true });
}
