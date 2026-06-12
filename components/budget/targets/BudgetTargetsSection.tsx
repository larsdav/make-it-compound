import type { MethodPageContext } from "@/lib/budget-methods/page-context";
import IncomeSection from "./IncomeSection";

/**
 * The income + edit-permission strip on /app/budget (2026-06-12 — the old
 * /app/settings/budget page redirects here). Method-target editing moved
 * INLINE into each method's dashboard/band (per-line edit/delete + add at
 * the top — see the canEdit prop on EnvelopeDashboard, ZeroBasedDashboard,
 * FiftyThirtyTwentyDashboard, PlanAheadBucketBand,
 * PayYourselfFirstDashboard); what remains here is what isn't a line item:
 *
 *   • The monthly-income card (every method budgets against it; the server
 *     recomputes method-derived values on save).
 *   • The household-partner notice (Gap 2: target edits are owner-only —
 *     the API enforces `owner_only` regardless; the dashboards above render
 *     without edit affordances).
 *   • The coach-managed notice for the custom method (read-only structure).
 *
 * IncomeSection broadcasts targets-refresh events so the self-fetching
 * method dashboards above reconcile after a save.
 */
export default function BudgetTargetsSection({ ctx }: { ctx: MethodPageContext }) {
  if (!ctx.method || !ctx.setupComplete || !ctx.setup) return null;

  if (ctx.isPartnerView) {
    return (
      <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 shadow-sm px-5 py-4">
        <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
          Only {ctx.ownerName ?? "the household owner"} can edit budget targets. This is your
          household&apos;s shared budget — changes show up for both of you automatically.
        </p>
      </div>
    );
  }

  if (ctx.method === "custom") {
    return (
      <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 shadow-sm px-5 py-4">
        <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
          Your coach manages your budget structure. Contact them to make changes.
        </p>
      </div>
    );
  }

  return (
    <IncomeSection
      initialIncomeCents={ctx.setup.monthlyIncomeCents}
      incomeSource={ctx.setup.incomeSource}
      method={ctx.method}
    />
  );
}
