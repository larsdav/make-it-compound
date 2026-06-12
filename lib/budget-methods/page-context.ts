/**
 * getMethodPageContext — the one cheap read that lets any consumer PAGE
 * frame itself around the viewer's budget method (budget, transactions,
 * analytics, forecast, goals, bills, reports, settings).
 *
 * Display keys off the budget OWNER's active setup row (same convention as
 * the /app dashboard): household partner view (Gap 2) is resolved FIRST via
 * getBudgetView, so a member following the owner's budget sees the owner's
 * method everywhere, not just on the dashboard. The full resolver
 * (resolveClientBudgetMethod) stays the answer for onboarding ROUTING —
 * pages that merely frame existing UI key off the setup row, because a
 * coach-default with no setup has nothing to render yet.
 *
 * dbGetBudgetSetup already filters archived_at/cancelled_at (active-setup
 * rule), and getBudgetView is React.cache'd, so calling this alongside the
 * dashboard's own reads costs one extra PK lookup at most.
 */

import { cache } from "react";
import type { CompoundEnv } from "@/lib/db/env";
import { getBudgetView } from "@/lib/budget-methods/household";
import { dbGetBudgetSetup, type BudgetSetupRow } from "@/lib/budget-methods/setup";
import { BUDGET_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";

export interface MethodPageContext {
  /** The budget owner's active method — null when no active setup row or
   *  the stored method string is unsupported (Gap 7 handles that on /app). */
  method: BudgetMethod | null;
  /** True when the active setup row has completed_at — method-aware page
   *  framing only renders for COMPLETED setups (in-progress setups keep the
   *  generic page; the dashboard owns the "setup in progress" card). */
  setupComplete: boolean;
  /** Household partner view (Gap 2): the viewer follows the owner's budget. */
  isPartnerView: boolean;
  /** Whose budget_setup + method tables the viewer reads (Gap 2) — the
   *  viewer's own id unless partner view. Method mapping lookups key off
   *  this id (mapping writes persist under the owner). */
  budgetOwnerId: string;
  /** The budget owner's display name for "viewing X's budget" labels. */
  ownerName: string | null;
  /** The owner's full setup row (parsed method_data views included) for
   *  pages that need method numbers (plan-ahead bucket totals, PYF target). */
  setup: BudgetSetupRow | null;
}

// Wrapped in React.cache (same convention as getBudgetView) so a page and
// the helpers it calls (mapping resolution, framing, targets sections) share
// one resolution — dbGetBudgetSetup costs two D1 reads plus the method_data
// parse, so repeat calls within a render are pure waste. Outside a request
// scope cache() is a transparent pass-through.
export const getMethodPageContext = cache(async function getMethodPageContext(
  env: CompoundEnv,
  userId: string,
): Promise<MethodPageContext> {
  const view = await getBudgetView(env, userId);
  const setup = await dbGetBudgetSetup(env.DB_CORE, view.budgetOwnerId);
  const method =
    setup && (BUDGET_METHODS as readonly string[]).includes(setup.budgetMethod)
      ? setup.budgetMethod
      : null;
  return {
    method,
    setupComplete: !!setup?.completedAt,
    isPartnerView: view.isPartnerView,
    budgetOwnerId: view.budgetOwnerId,
    ownerName: view.ownerName,
    setup,
  };
});

/** Convenience: the method-framing branch most pages need — a completed
 *  setup on a supported method. */
export function framedMethod(ctx: MethodPageContext): BudgetMethod | null {
  return ctx.setupComplete ? ctx.method : null;
}
