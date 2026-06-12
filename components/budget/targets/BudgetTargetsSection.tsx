import { getEnvAsync } from "@/lib/cf-context";
import type { MethodPageContext } from "@/lib/budget-methods/page-context";
import { dbListFixedBills, dbListSinkingFunds } from "@/lib/budget-methods/setup";
import { dbListFiftyThirtyTwentyCategories } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { computeZeroBasedSpendForUsers, dbListZeroBasedCategories } from "@/lib/budget-methods/zero-based/setup";
import { dbListEnvelopes } from "@/lib/budget-methods/envelope/setup";
import IncomeSection from "./IncomeSection";
import PlanAheadTargetsEditor from "./PlanAheadTargetsEditor";
import FiftyThirtyTwentyTargetsEditor from "./FiftyThirtyTwentyTargetsEditor";
import ZeroBasedTargetsEditor from "./ZeroBasedTargetsEditor";
import EnvelopeTargetsEditor from "./EnvelopeTargetsEditor";
import PayYourselfFirstTargetEditor from "./PayYourselfFirstTargetEditor";

function Disclosure({ children, subtitle }: { children: React.ReactNode; subtitle: string }) {
  return (
    <details className="group rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 shadow-sm">
      <summary className="cursor-pointer list-none px-5 py-4 flex items-center justify-between min-h-[44px]">
        <span>
          <span className="text-sm font-bold text-brand-black dark:text-ink-50">Edit budget targets</span>
          <span className="block text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">{subtitle}</span>
        </span>
        <span aria-hidden className="text-gray-400 text-sm transition-transform group-open:rotate-180">▾</span>
      </summary>
      <div className="px-5 pb-5 space-y-4">{children}</div>
    </details>
  );
}

/**
 * Inline budget-targets editing on /app/budget (2026-06-12) — the SOLE
 * editing surface for method targets; the old /app/settings/budget page now
 * redirects here. Method-aware (Gap 13 semantics unchanged):
 *
 *   • Plan Ahead — day-to-day target, fixed bills, sinking funds.
 *   • 50/30/20 — percentage split + category bucket assignments.
 *   • Zero-based — full category editor with inline auto-save + the
 *     soft-delete/orphan flow.
 *   • Envelope — rename / refund / archive / add (funding changes apply from
 *     next month; archive is always a soft delete).
 *   • Pay Yourself First — the savings target, the method's one number.
 *   • Custom — read-only (the coach manages the structure).
 *
 * Household partners (Gap 2) get a read-only notice — target edits are
 * owner-only (the API enforces `owner_only` regardless). Editors broadcast
 * targets-refresh events so the self-fetching method dashboards above
 * reconcile after a save.
 */
export default async function BudgetTargetsSection({ ctx }: { ctx: MethodPageContext }) {
  if (!ctx.method || !ctx.setupComplete || !ctx.setup) return null;

  if (ctx.isPartnerView) {
    return (
      <Disclosure subtitle="This household budget is shared">
        <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
          Only {ctx.ownerName ?? "the household owner"} can edit budget targets. This is your
          household&apos;s shared budget — changes show up for both of you automatically.
        </p>
      </Disclosure>
    );
  }

  if (ctx.method === "custom") {
    return (
      <Disclosure subtitle="Your coach manages this budget">
        <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
          Your coach manages your budget structure. Contact them to make changes.
        </p>
      </Disclosure>
    );
  }

  const env = await getEnvAsync();
  const setup = ctx.setup;
  const ownerId = ctx.budgetOwnerId;

  let methodEditor: React.ReactNode = null;
  if (ctx.method === "plan_ahead") {
    const [bills, funds] = await Promise.all([
      dbListFixedBills(env.DB_CORE, ownerId),
      dbListSinkingFunds(env.DB_CORE, ownerId),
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
  } else if (ctx.method === "fifty_thirty_twenty") {
    const categories = await dbListFiftyThirtyTwentyCategories(env.DB_CORE, ownerId);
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
  } else if (ctx.method === "zero_based") {
    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const [categories, spendByUser] = await Promise.all([
      dbListZeroBasedCategories(env.DB_CORE, ownerId),
      computeZeroBasedSpendForUsers([ownerId], env, monthStart),
    ]);
    const spend = spendByUser.get(ownerId);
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
  } else if (ctx.method === "envelope") {
    const envelopes = await dbListEnvelopes(env.DB_CORE, ownerId);
    methodEditor = (
      <EnvelopeTargetsEditor
        initialEnvelopes={envelopes.map((e) => ({
          id:                  e.id,
          name:                e.name,
          monthlyFundingCents: e.monthlyFundingCents,
        }))}
      />
    );
  } else if (ctx.method === "pay_yourself_first") {
    const md = setup.payYourselfFirstData;
    methodEditor = (
      <PayYourselfFirstTargetEditor
        monthlyIncomeCents={setup.monthlyIncomeCents}
        initialTargetType={md.savings_target_type}
        initialTargetValue={md.savings_target_value}
        initialTargetCents={md.savings_target_cents}
      />
    );
  }

  return (
    <Disclosure subtitle="Income and your method's targets — changes save in place">
      <IncomeSection
        initialIncomeCents={setup.monthlyIncomeCents}
        method={ctx.method}
      />
      {methodEditor}
    </Disclosure>
  );
}
