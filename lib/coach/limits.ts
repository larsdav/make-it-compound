/**
 * Server-side enforcement of coach client limits — runs on D1.
 *
 * NEVER trust client-side counts. Every code path that creates a new
 * coach_connections row or accepts a client_invitations row must call
 * `enforceClientLimit(coachId)` first and fail closed on { ok: false }.
 */

import { getEnvAsync } from "@/lib/cf-context";

export interface ClientLimitState {
  ok: boolean;
  limit: number;
  active: number;
  plan: string | null;
  pendingPlan?: boolean;
  reason?: string;
}

export async function enforceClientLimit(coachId: string): Promise<ClientLimitState> {
  const env = await getEnvAsync();

  const [sub, profile, activeRow] = await Promise.all([
    env.DB_CORE
      .prepare(
        "SELECT plan, status, client_limit FROM coach_subscriptions WHERE coach_id = ? LIMIT 1",
      )
      .bind(coachId)
      .first<{ plan: string; status: string; client_limit: number }>(),
    env.DB_CORE
      .prepare(
        "SELECT client_limit, application_status FROM coach_profiles WHERE id = ? LIMIT 1",
      )
      .bind(coachId)
      .first<{ client_limit: number; application_status: string }>(),
    env.DB_CORE
      .prepare(
        "SELECT COUNT(*) AS n FROM coach_connections WHERE coach_id = ? AND status = 'active'",
      )
      .bind(coachId)
      .first<{ n: number }>(),
  ]);

  const hasActiveSub = !!sub && (sub.status === "active" || sub.status === "trialing");
  const limit = hasActiveSub ? sub.client_limit : (profile?.client_limit ?? 0);
  const active = activeRow?.n ?? 0;
  const plan = sub?.plan ?? null;

  if (profile?.application_status !== "approved") {
    return { ok: false, limit, active, plan, reason: "coach_application_not_approved" };
  }
  if (!hasActiveSub) {
    return { ok: false, limit, active, plan, pendingPlan: true, reason: "no_active_coach_subscription" };
  }
  if (active >= limit) {
    return { ok: false, limit, active, plan, reason: "client_limit_reached" };
  }
  return { ok: true, limit, active, plan };
}

export async function getClientLimitState(coachId: string): Promise<{ limit: number; active: number; pct: number }> {
  const state = await enforceClientLimit(coachId);
  const pct = state.limit > 0 ? state.active / state.limit : 0;
  return { limit: state.limit, active: state.active, pct };
}

export function clientLimitForPlan(plan: "starter" | "growth" | "pro"): number {
  switch (plan) {
    case "starter": return 10;
    case "growth": return 30;
    case "pro": return 100_000;
  }
}
