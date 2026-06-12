/**
 * GET /api/settings/budget — the budget-targets editor's state (Gap 13).
 *
 * Method-aware: resolves the viewer's budget view (household partner →
 * owner's budget, read-only) and the resolved method, then returns the
 * editable state for that method. Plan Ahead carries bills + funds +
 * day-to-day; 50/30/20 carries percentages + bucket categories; envelope
 * carries the active envelopes (name/color/funding — funding edits apply to
 * FUTURE months only). The zero-based editor reads /api/zero-based/summary
 * (it needs per-category spent-this-month); custom is coach-managed (no
 * editable block); PYF's target is edited on the budget-method settings
 * screen.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { getBudgetView } from "@/lib/budget-methods/household";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { dbGetBudgetSetup, dbListFixedBills, dbListSinkingFunds } from "@/lib/budget-methods/setup";
import { dbListFiftyThirtyTwentyCategories } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { dbListEnvelopes } from "@/lib/budget-methods/envelope/setup";
import { dbListActiveLinksWithTargetNames } from "@/lib/budget-methods/target-links";
import { CUSTOM_COLOR_RAMPS } from "@/lib/budget-methods/types";
import type { BudgetTargetsStateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.settings.budget" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const view = await getBudgetView(env, user.id);
    const [method, setup] = await Promise.all([
      resolveClientBudgetMethod(env, user.id),
      dbGetBudgetSetup(env.DB_CORE, view.budgetOwnerId),
    ]);

    const body: BudgetTargetsStateResponse = {
      method,
      setupComplete:      !!setup?.completedAt,
      isPartnerView:      view.isPartnerView,
      ownerName:          view.ownerName,
      monthlyIncomeCents: setup?.monthlyIncomeCents ?? null,
      incomeSource:       setup?.incomeSource ?? null,
      planAhead:          null,
      fiftyThirtyTwenty:  null,
      envelope:           null,
    };

    if (method === "plan_ahead" && setup) {
      const [bills, funds] = await Promise.all([
        dbListFixedBills(env.DB_CORE, view.budgetOwnerId),
        dbListSinkingFunds(env.DB_CORE, view.budgetOwnerId),
      ]);
      body.planAhead = {
        daytodayBudgetCents: setup.methodData.daytoday_budget_cents,
        fixedBills: bills.map((b) => ({
          id:           b.id,
          merchantName: b.merchantName,
          amountCents:  b.amountCents,
          dueDay:       b.dueDay,
        })),
        sinkingFunds: funds.map((f) => ({
          id:                       f.id,
          name:                     f.name,
          monthlyContributionCents: f.monthlyContributionCents,
          annualTargetCents:        f.annualTargetCents,
          savedToDateCents:         f.savedToDateCents,
        })),
      };
    }

    if (method === "envelope" && setup) {
      const [envelopes, linkedTargets] = await Promise.all([
        dbListEnvelopes(env.DB_CORE, view.budgetOwnerId),
        dbListActiveLinksWithTargetNames(env.DB_CORE, view.budgetOwnerId, "envelope"),
      ]);
      body.envelope = {
        envelopes: envelopes.map((e) => ({
          id:                  e.id,
          name:                e.name,
          color:               (CUSTOM_COLOR_RAMPS as readonly string[]).includes(e.color ?? "")
            ? (e.color as (typeof CUSTOM_COLOR_RAMPS)[number])
            : null,
          monthlyFundingCents: e.monthlyFundingCents,
          sortOrder:           e.sortOrder,
          linkedTarget:        linkedTargets.get(e.id) ?? null,
        })),
      };
    }

    if (method === "fifty_thirty_twenty" && setup) {
      const categories = await dbListFiftyThirtyTwentyCategories(env.DB_CORE, view.budgetOwnerId);
      const md = setup.fiftyThirtyTwentyData;
      body.fiftyThirtyTwenty = {
        needsTargetPct:   md.needs_target_pct,
        wantsTargetPct:   md.wants_target_pct,
        savingsTargetPct: md.savings_target_pct,
        categories: categories.map((c) => ({
          id:        c.id,
          bucket:    c.bucket,
          name:      c.name,
          sortOrder: c.sortOrder,
        })),
      };
    }

    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
