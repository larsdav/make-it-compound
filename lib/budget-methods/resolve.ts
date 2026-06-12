/**
 * Centralized budget-method resolution. ALWAYS use this — never read
 * budget_setup.budget_method directly from feature code, because the
 * resolved method considers coach overrides too.
 *
 * Resolution order (specs/budget-methods.md):
 *   1. coach_connections.budget_method — per-client override the coach set
 *      explicitly (or stamped at invite redemption).
 *   2. budget_setup.budget_method — the method the client is already on
 *      (complete OR in progress). This sits ABOVE the coach default so a
 *      coach changing their default never cascades onto existing clients,
 *      and a client whose coach disconnects keeps budgeting the same way.
 *   3. coach_settings.default_budget_method — only when the coach does NOT
 *      allow client choice (when they do, the default is a picker
 *      recommendation, not an assignment).
 *   4. null — no coach (direct signup) or coach allows choice and the client
 *      hasn't picked yet → send them to /app/onboarding/method.
 *
 * Household partner view (Gap 2): the view is resolved FIRST via
 * getBudgetView — a household member following the owner's budget resolves
 * exactly as the owner would (the owner's coach override, the owner's
 * setup, the owner's coach default). Members with their own active setup
 * resolve as themselves, unchanged.
 */

import { cache } from "react";
import type { CompoundEnv } from "@/lib/db/env";
import { getBudgetView } from "@/lib/budget-methods/household";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { dbGetCoachSettings } from "@/lib/budget-methods/coach-settings";
import { BUDGET_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";

export interface ResolvedBudgetMethod {
  method: BudgetMethod | null;
  source: "coach_override" | "own_setup" | "coach_default" | "none";
  /** True when the client may pick their own method (no coach, or the coach
   *  enabled client choice). Drives whether the picker is shown. */
  allowClientChoice: boolean;
  /** The coach's default method when connected — the picker pre-highlights
   *  it as "Your coach recommends this". Null without a coach. */
  coachDefault: BudgetMethod | null;
  /** True when the client's budget_setup row has completed_at. */
  setupComplete: boolean;
}

function asMethod(raw: string | null | undefined): BudgetMethod | null {
  return raw && (BUDGET_METHODS as readonly string[]).includes(raw) ? (raw as BudgetMethod) : null;
}

// Wrapped in React.cache (same convention as getBudgetView): pages and the
// helpers they call (mapping resolution, Vectorize stamping, framing) often
// re-resolve within one render — each uncached call costs 3-4 D1 reads.
// Outside a request scope cache() is a transparent pass-through.
export const resolveClientBudgetMethodDetailed = cache(async function resolveClientBudgetMethodDetailed(
  env: CompoundEnv,
  userId: string,
): Promise<ResolvedBudgetMethod> {
  // Household partner view: resolve as the budget owner (specs/budget-methods.md
  // §Households). A partner can never pick their own method, so client choice
  // is forced off for them below.
  const view = await getBudgetView(env, userId);
  const subjectId = view.budgetOwnerId;

  const [connection, setup] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT coach_id, budget_method FROM coach_connections
         WHERE customer_id = ? AND status = 'active' LIMIT 1`,
      )
      .bind(subjectId)
      .first<{ coach_id: string; budget_method: string | null }>(),
    dbGetBudgetSetup(env.DB_CORE, subjectId),
  ]);

  const coachSettings = connection
    ? await dbGetCoachSettings(env.DB_CORE, connection.coach_id)
    : null;
  const allowClientChoice =
    !view.isPartnerView && (!connection || (coachSettings?.allowClientChoice ?? false));
  const coachDefault = coachSettings?.defaultBudgetMethod ?? null;
  const setupComplete = !!setup?.completedAt;

  const override = asMethod(connection?.budget_method);
  if (override) {
    return { method: override, source: "coach_override", allowClientChoice, coachDefault, setupComplete };
  }
  if (setup) {
    return { method: setup.budgetMethod, source: "own_setup", allowClientChoice, coachDefault, setupComplete };
  }
  if (connection && coachSettings && !coachSettings.allowClientChoice) {
    return { method: coachSettings.defaultBudgetMethod, source: "coach_default", allowClientChoice, coachDefault, setupComplete };
  }
  return { method: null, source: "none", allowClientChoice, coachDefault, setupComplete };
});

/** Convenience wrapper when only the method matters. */
export async function resolveClientBudgetMethod(
  env: CompoundEnv,
  userId: string,
): Promise<BudgetMethod | null> {
  return (await resolveClientBudgetMethodDetailed(env, userId)).method;
}
