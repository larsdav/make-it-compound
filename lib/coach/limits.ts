/**
 * Server-side enforcement of coach client limits.
 *
 * NEVER trust client-side counts. Every code path that creates a new
 * coach_connections row or accepts a client_invitations row must call
 * `enforceClientLimit(coachId)` first and fail closed on { ok: false }.
 *
 * The limit comes from `coach_subscriptions.client_limit` when the coach
 * has an active subscription, otherwise from `coach_profiles.client_limit`
 * (used during trial / pre-billing).
 */

import { createAdminClient } from "@/lib/supabase/admin";

export interface ClientLimitState {
  ok:           boolean;            // true if a new client can be added
  limit:        number;              // effective limit
  active:       number;              // current active client count
  plan:         string | null;       // current coach plan, or null
  pendingPlan?: boolean;             // true when coach has no subscription yet
  reason?:      string;
}

/**
 * Check whether the coach can add ONE MORE client right now.
 *
 * Calling this before `coach_connections.insert()` (or before accepting an
 * invitation) prevents race-prone client-side checks.
 */
export async function enforceClientLimit(coachId: string): Promise<ClientLimitState> {
  const admin = createAdminClient();

  const [
    { data: sub },
    { data: profile },
    { count: activeCount },
  ] = await Promise.all([
    admin
      .from("coach_subscriptions")
      .select("plan, status, client_limit")
      .eq("coach_id", coachId)
      .maybeSingle(),
    admin
      .from("coach_profiles")
      .select("client_limit, application_status")
      .eq("id", coachId)
      .maybeSingle(),
    admin
      .from("coach_connections")
      .select("id", { count: "exact", head: true })
      .eq("coach_id", coachId)
      .eq("status", "active"),
  ]);

  const hasActiveSub = sub && (sub.status === "active" || sub.status === "trialing");
  const limit        = hasActiveSub ? sub.client_limit : (profile?.client_limit ?? 0);
  const active       = activeCount ?? 0;
  const plan         = sub?.plan ?? null;

  if (profile?.application_status !== "approved") {
    return {
      ok: false, limit, active, plan,
      reason: "coach_application_not_approved",
    };
  }

  if (!hasActiveSub) {
    return {
      ok: false, limit, active, plan, pendingPlan: true,
      reason: "no_active_coach_subscription",
    };
  }

  if (active >= limit) {
    return {
      ok: false, limit, active, plan,
      reason: "client_limit_reached",
    };
  }

  return { ok: true, limit, active, plan };
}

/** Convenience: just the headline numbers for UI display. */
export async function getClientLimitState(coachId: string): Promise<{ limit: number; active: number; pct: number }> {
  const state = await enforceClientLimit(coachId);
  const pct   = state.limit > 0 ? state.active / state.limit : 0;
  return { limit: state.limit, active: state.active, pct };
}

/** Map coach plan → effective client limit. Single source of truth. */
export function clientLimitForPlan(plan: "starter" | "growth" | "pro"): number {
  switch (plan) {
    case "starter": return 10;
    case "growth":  return 30;
    case "pro":     return 100_000; // effectively unlimited; finite for indexing
  }
}
