/**
 * Server-side enforcement of coach client limits — runs on D1.
 *
 * NEVER trust client-side counts. Every code path that creates a new
 * coach_connections row or accepts a client_invitations row must call
 * `enforceClientLimit(coachId)` first and fail closed on { ok: false }.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { COACH_PLAN_BY_KEY } from "@/lib/coach/plans";
import { isPlatformAdminById } from "@/lib/auth/require-admin";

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

  // The authoritative client limit lives in `coach_subscriptions.client_limit`,
  // written by the Paddle webhook when the plan is chosen. We deliberately
  // do NOT read `coach_profiles.client_limit` anymore — it was a
  // denormalized copy of the same value and a sync hazard. The column
  // remains in the schema for now (deprecated; safe to drop in a future
  // migration), but no enforcement path reads it.
  const [sub, profile, activeRow] = await Promise.all([
    env.DB_CORE
      .prepare(
        "SELECT plan, status, client_limit FROM coach_subscriptions WHERE coach_id = ? LIMIT 1",
      )
      .bind(coachId)
      .first<{ plan: string; status: string; client_limit: number }>(),
    env.DB_CORE
      .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
      .bind(coachId)
      .first<{ application_status: string }>(),
    env.DB_CORE
      .prepare(
        "SELECT COUNT(*) AS n FROM coach_connections WHERE coach_id = ? AND status = 'active'",
      )
      .bind(coachId)
      .first<{ n: number }>(),
  ]);

  const hasActiveSub = !!sub && (sub.status === "active" || sub.status === "trialing");
  // Pre-subscription display value: the Starter cap so the pending-plan
  // banner can show "0/10" instead of "0/0".
  const limit  = hasActiveSub ? sub.client_limit : clientLimitForPlan("starter");
  const active = activeRow?.n ?? 0;
  const plan   = sub?.plan ?? null;

  const notApproved = profile?.application_status !== "approved";
  const atLimit = active >= limit;

  if (notApproved || !hasActiveSub || atLimit) {
    // Founder admin bypass (isPlatformAdminById: role='admin' AND ADMIN_EMAIL
    // match — never bare role='admin'). The lookup only runs when one of the
    // three gates would otherwise deny, matching the resolvePlanTier pattern;
    // fails closed on error.
    if (await isPlatformAdminById(coachId, env).catch(() => false)) {
      return { ok: true, limit: Number.MAX_SAFE_INTEGER, active, plan };
    }
    if (notApproved) {
      return { ok: false, limit, active, plan, reason: "coach_application_not_approved" };
    }
    if (!hasActiveSub) {
      return { ok: false, limit, active, plan, pendingPlan: true, reason: "no_active_coach_subscription" };
    }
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
  return COACH_PLAN_BY_KEY[plan].clientLimit;
}
