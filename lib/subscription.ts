/**
 * Subscription helpers — server-side only.
 *
 *   • ensureSubscription(userId) — idempotently creates a 14-day free trial
 *     row if the user has no subscription. Existing rows (including the
 *     grandfathered `legacy_free / active` ones from migration 0021) are
 *     left untouched.
 *
 *   • getSubscription(userId)    — admin-client read of the current row.
 *
 *   • gateForApp(subscription)   — pure function returning whether the user
 *     can access /app/* and where to redirect if not. Used by middleware.
 *
 * Writes always go through the service-role client because the subscriptions
 * table has no client-side INSERT/UPDATE/DELETE policies (Stripe webhook is
 * the only normal mutator; this helper covers first-auth bootstrap).
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type { Subscription } from "@/supabase/types";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";

// Re-export the pure gate helpers so callers have a single import surface.
// Implementations live in schemas/domain/subscription.ts (edge-safe).
export { gateForApp, isPathAlwaysAllowed } from "@/schemas/domain/subscription";
export type { GateDecision } from "@/schemas/domain/subscription";

const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000;

export interface EnsureSubscriptionResult {
  subscription: Subscription;
  created:      boolean;
}

/**
 * Look up the user's subscription. If none exists, insert a free_trial row
 * with `status = trialing` and `trial_ends_at = now + 14 days`. Idempotent:
 * concurrent first-auth requests are made safe by the table's
 * `unique (user_id)` constraint — the second insert errors with 23505 and
 * we fall through to re-fetch the winning row.
 */
export async function ensureSubscription(userId: string): Promise<EnsureSubscriptionResult> {
  const admin = createAdminClient();

  const existing = await admin
    .from("subscriptions")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (existing.data) {
    return { subscription: existing.data, created: false };
  }
  if (existing.error && existing.error.code !== "PGRST116") {
    throw new Error(`ensureSubscription read failed: ${existing.error.message}`);
  }

  const now           = new Date();
  const trialEndsAt   = new Date(now.getTime() + TRIAL_MS).toISOString();

  const insert = await admin
    .from("subscriptions")
    .insert({
      user_id:       userId,
      plan:          "free_trial",
      status:        "trialing",
      trial_ends_at: trialEndsAt,
    })
    .select("*")
    .single();

  if (insert.error) {
    // Race-condition path: another request inserted between our read and
    // write. Re-fetch the winning row.
    if (insert.error.code === "23505" || /duplicate|unique/i.test(insert.error.message)) {
      const refetch = await admin
        .from("subscriptions")
        .select("*")
        .eq("user_id", userId)
        .single();
      if (refetch.error || !refetch.data) {
        throw new Error(`ensureSubscription refetch failed: ${refetch.error?.message ?? "no row"}`);
      }
      return { subscription: refetch.data, created: false };
    }
    throw new Error(`ensureSubscription insert failed: ${insert.error.message}`);
  }

  return { subscription: insert.data, created: true };
}

/** Plain admin-client read; returns null if no row. */
export async function getSubscription(userId: string): Promise<Subscription | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("subscriptions")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error && error.code !== "PGRST116") {
    throw new Error(`getSubscription failed: ${error.message}`);
  }
  return data ?? null;
}

