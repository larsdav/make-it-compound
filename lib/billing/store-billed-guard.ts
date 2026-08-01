/**
 * Store-billed guard for the web billing routes (migration 0149).
 *
 * A LIVE subscription billed by an app store ('apple' today, 'google' later)
 * is managed IN that store — Paddle checkout would double-bill, and the
 * cancel/portal/change-plan/pause routes would act on Paddle refs the row
 * doesn't have. Every consumer billing route calls this right after auth and
 * returns the 409 when non-null.
 *
 * `store_billed` is a STABLE code (mobile/web contract — never rename;
 * provider-neutral by design so Google Play needs no new code).
 * Lapsed/cancelled store rows return null — web win-back checkout is
 * legitimate and takes the row over (the Paddle webhook restamps provider).
 */

import { getEnvAsync } from "@/lib/cf-context";
import { apiError } from "@/lib/api-error";

const LIVE_STATUSES = new Set(["active", "trialing", "past_due", "paused"]);

export const STORE_BILLED_MESSAGE =
  "Your subscription is billed through the app store on your phone. Manage it there — the App Store on iPhone, or Google Play on Android — not on the web.";

export async function storeBilledGuard(userId: string): Promise<Response | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT billing_provider, status FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<{ billing_provider: string; status: string }>();
  if (row && row.billing_provider !== "paddle" && LIVE_STATUSES.has(row.status)) {
    return apiError(409, STORE_BILLED_MESSAGE, { code: "store_billed" });
  }
  return null;
}
