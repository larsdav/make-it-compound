/**
 * POST /api/billing/annual-upsell/dismiss
 *
 * Permanently dismisses the annual-upgrade banner on /app/settings/billing.
 * No TTL — once a monthly subscriber declines, we don't ask again.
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
  await env.KV_CACHE.put(`annual_upsell_dismissed:${user.id}`, "1");
  return NextResponse.json({ dismissed: true });
}
