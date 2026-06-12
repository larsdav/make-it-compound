/**
 * Shared analytics seam for the budget-method onboarding funnel (Gap 4).
 *
 * The four method complete routes (plan-ahead / zero-based /
 * fifty-thirty-twenty / custom) all converge here so `onboarding.completed`
 * is computed one way: source (migration vs coach_invite vs new_signup),
 * steps_completed (a per-method constant — the flows don't persist per-step
 * progress), and minutes_to_complete (now − budget_setup.created_at).
 *
 * Event vocabulary: lib/analytics/events.ts. Behavioral contract for the
 * funnel itself: specs/budget-methods.md.
 */

import type { AnalyticsEngineDataset } from "@cloudflare/workers-types";
import type { D1Queryable } from "@/lib/db/server-session";
import { trackEvent } from "@/lib/analytics/events";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import type { BudgetSetupRow } from "@/lib/budget-methods/setup";
import { logger } from "@/lib/log";

const log = logger.child({ module: "budget-methods.setup-analytics" });

/** Server-saved steps per method flow (connect-accounts is skippable and the
 *  summary screen saves nothing, so neither counts). Keep in sync with the
 *  `onboarding.step_completed` calls in the /api/onboarding/* routes. */
export const METHOD_STEP_COUNT: Record<BudgetMethod, number> = {
  plan_ahead:          3, // fixed_bills, daytoday_budget, sinking_funds
  zero_based:          2, // income, categories
  fifty_thirty_twenty: 3, // income, percentages, categories
  custom:              1, // income (bucket targets are saved by the complete route)
  pay_yourself_first:  2, // income, savings_target
  envelope:            2, // income, envelopes
};

/** True when the user has an active coach connection — used to attribute the
 *  funnel source. Cheap indexed lookup; never throws. */
export async function hasActiveCoachConnection(
  db: D1Queryable,
  userId: string,
): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `SELECT 1 AS x FROM coach_connections
         WHERE customer_id = ? AND status = 'active' LIMIT 1`,
      )
      .bind(userId)
      .first<{ x: number }>();
    return !!row;
  } catch (err) {
    log.warn("coach_connection_lookup_failed", { userId, err: String(err) });
    return false;
  }
}

/**
 * Fire `onboarding.completed` for a just-finished budget setup. Call only on
 * the FIRST completion (the routes already gate on `alreadyComplete`).
 * Best-effort: any failure is logged, never thrown.
 */
export async function trackBudgetSetupCompleted(
  env:      { ANALYTICS?: AnalyticsEngineDataset },
  db:       D1Queryable,
  userId:   string,
  setup:    Pick<BudgetSetupRow, "budgetMethod" | "createdAt">,
  migrated: boolean,
): Promise<void> {
  try {
    const source = migrated
      ? ("migration" as const)
      : (await hasActiveCoachConnection(db, userId))
        ? ("coach_invite" as const)
        : ("new_signup" as const);
    const startedMs = Date.parse(setup.createdAt);
    const minutes = Number.isFinite(startedMs)
      ? Math.max(0, Math.round((Date.now() - startedMs) / 60_000))
      : 0;
    trackEvent(env, "onboarding.completed", {
      user_id:             userId,
      method:              setup.budgetMethod,
      source,
      steps_completed:     METHOD_STEP_COUNT[setup.budgetMethod],
      minutes_to_complete: minutes,
    });
  } catch (err) {
    log.warn("track_setup_completed_failed", { userId, err: String(err) });
  }
}
