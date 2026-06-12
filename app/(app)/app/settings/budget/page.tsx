import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup, dbListFixedBills, dbListSinkingFunds } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { getBudgetView } from "@/lib/budget-methods/household";
import { dbListFiftyThirtyTwentyCategories } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { computeZeroBasedSpendForUsers, dbListZeroBasedCategories } from "@/lib/budget-methods/zero-based/setup";
import { dbListEnvelopes } from "@/lib/budget-methods/envelope/setup";
import { METHOD_ONBOARDING_PATH, IMPLEMENTED_METHODS } from "@/lib/budget-methods/types";
import IncomeSection from "./IncomeSection";
import PlanAheadTargetsEditor from "./PlanAheadTargetsEditor";
import FiftyThirtyTwentyTargetsEditor from "./FiftyThirtyTwentyTargetsEditor";
import ZeroBasedTargetsEditor from "./ZeroBasedTargetsEditor";
import EnvelopeTargetsEditor from "./EnvelopeTargetsEditor";

export const metadata: Metadata = {
  title: "Budget Targets",
  robots: { index: false, follow: false },
};

function ReadOnlyNotice({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">{children}</p>
    </div>
  );
}

/**
 * /app/settings/budget — method-aware budget-targets editor (Gap 13): adjust
 * an existing setup without redoing onboarding or switching methods.
 *
 *   • Plan Ahead — day-to-day target, fixed bills, sinking funds.
 *   • 50/30/20 — percentage split + category bucket assignments.
 *   • Zero-based — full category editor with inline auto-save + the
 *     soft-delete/orphan flow.
 *   • Envelope — rename / refund / archive / add envelopes (funding changes
 *     apply from next month; archive is always a soft delete).
 *   • Custom — read-only (the coach manages the structure).
 *   • PYF — redirects to /app/settings/budget-method, where the savings
 *     target is already editable (Sprint 6).
 *
 * Household partners (Gap 2) get a read-only notice — target edits are
 * owner-only (the API enforces `owner_only` regardless).
 */
export default async function BudgetTargetsSettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const view = await getBudgetView(env, user.id);
  const [method, setup] = await Promise.all([
    resolveClientBudgetMethod(env, user.id),
    dbGetBudgetSetup(env.DB_CORE, view.budgetOwnerId),
  ]);

  if (method === "pay_yourself_first") redirect("/app/settings/budget-method");
  if (!method || !setup) redirect("/app/onboarding/method");
  if (!setup.completedAt) {
    const path = (IMPLEMENTED_METHODS as readonly string[]).includes(method)
      ? METHOD_ONBOARDING_PATH[method as (typeof IMPLEMENTED_METHODS)[number]]
      : "/app/onboarding/method";
    redirect(path);
  }

  const header = (
    <div>
      <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
      <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50">Budget Targets</h1>
    </div>
  );

  if (view.isPartnerView) {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
        {header}
        <ReadOnlyNotice>
          Only {view.ownerName ?? "the household owner"} can edit budget targets. This is your
          household&apos;s shared budget — changes show up for both of you automatically.
        </ReadOnlyNotice>
      </div>
    );
  }

  if (method === "custom") {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
        {header}
        <ReadOnlyNotice>
          Your coach manages your budget structure. Contact them to make changes.
        </ReadOnlyNotice>
      </div>
    );
  }

  let methodEditor: React.ReactNode = null;
  if (method === "plan_ahead") {
    const [bills, funds] = await Promise.all([
      dbListFixedBills(env.DB_CORE, view.budgetOwnerId),
      dbListSinkingFunds(env.DB_CORE, view.budgetOwnerId),
    ]);
    methodEditor = (
      <PlanAheadTargetsEditor
        initialDaytodayCents={setup.methodData.daytoday_budget_cents}
        initialBills={bills.map((b) => ({
          id:           b.id,
          merchantName: b.merchantName,
          amountCents:  b.amountCents,
          dueDay:       b.dueDay,
        }))}
        initialFunds={funds.map((f) => ({
          id:                       f.id,
          name:                     f.name,
          monthlyContributionCents: f.monthlyContributionCents,
          annualTargetCents:        f.annualTargetCents,
          savedToDateCents:         f.savedToDateCents,
        }))}
      />
    );
  } else if (method === "fifty_thirty_twenty") {
    const categories = await dbListFiftyThirtyTwentyCategories(env.DB_CORE, view.budgetOwnerId);
    methodEditor = (
      <FiftyThirtyTwentyTargetsEditor
        monthlyIncomeCents={setup.monthlyIncomeCents}
        initialPercentages={{
          needs:   setup.fiftyThirtyTwentyData.needs_target_pct,
          wants:   setup.fiftyThirtyTwentyData.wants_target_pct,
          savings: setup.fiftyThirtyTwentyData.savings_target_pct,
        }}
        initialCategories={categories.map((c) => ({
          id:        c.id,
          bucket:    c.bucket,
          name:      c.name,
          sortOrder: c.sortOrder,
        }))}
      />
    );
  } else if (method === "zero_based") {
    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const [categories, spendByUser] = await Promise.all([
      dbListZeroBasedCategories(env.DB_CORE, view.budgetOwnerId),
      computeZeroBasedSpendForUsers([view.budgetOwnerId], env, monthStart),
    ]);
    const spend = spendByUser.get(view.budgetOwnerId);
    methodEditor = (
      <ZeroBasedTargetsEditor
        monthlyIncomeCents={setup.monthlyIncomeCents}
        initialCategories={categories.map((c) => ({
          id:                 c.id,
          name:               c.name,
          group:              c.categoryGroup,
          monthlyBudgetCents: c.monthlyBudgetCents,
          sortOrder:          c.sortOrder,
          spentCents:         spend?.spentByCategory.get(c.id) ?? 0,
        }))}
      />
    );
  } else if (method === "envelope") {
    const envelopes = await dbListEnvelopes(env.DB_CORE, view.budgetOwnerId);
    methodEditor = (
      <EnvelopeTargetsEditor
        initialEnvelopes={envelopes.map((e) => ({
          id:                  e.id,
          name:                e.name,
          monthlyFundingCents: e.monthlyFundingCents,
        }))}
      />
    );
  }

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      {header}
      <IncomeSection
        initialIncomeCents={setup.monthlyIncomeCents}
        method={method}
      />
      {methodEditor}
    </div>
  );
}
