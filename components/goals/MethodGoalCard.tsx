/**
 * Method tie-in on /app/goals — prevents double-tracking between the goals
 * feature and budget-method concepts that already behave like goals:
 *
 *   • pay_yourself_first — the savings target IS the method's built-in first
 *     goal; surface it so the user doesn't create a duplicate manual goal.
 *   • plan_ahead — sinking funds are per-category savings targets that live
 *     on the budget page; cross-link instead of duplicating them here.
 *
 * Other methods render nothing. Pure-props server component.
 */

import Link from "next/link";
import { fmtCentsRound } from "@/lib/format";
import { framedMethod, type MethodPageContext } from "@/lib/budget-methods/page-context";

export default function MethodGoalCard({ ctx }: { ctx: MethodPageContext }) {
  const method = framedMethod(ctx);

  if (method === "pay_yourself_first" && ctx.setup) {
    const target = ctx.setup.payYourselfFirstData.savings_target_cents;
    if (target <= 0) return null;
    return (
      <section className="rounded-2xl border border-brand-green/25 dark:border-emerald-400/25 bg-brand-green/5 dark:bg-emerald-400/5 p-5">
        <p className="text-xs font-semibold text-brand-green dark:text-emerald-400 uppercase tracking-wider mb-1">
          Your built-in first goal
        </p>
        <p className="text-sm text-brand-black dark:text-ink-50">
          Your budget method already saves{" "}
          <strong className="tabular-nums">{fmtCentsRound(target)}/month</strong> first, before
          anything else — that&apos;s a goal you&apos;re hitting every month it lands. Goals you add
          below stack on top of it.
        </p>
        <Link
          href="/app/budget"
          className="mt-2 inline-flex items-center min-h-[36px] text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline"
        >
          See this month&apos;s transfer status →
        </Link>
      </section>
    );
  }

  if (method === "plan_ahead") {
    return (
      <p className="text-xs text-gray-500 dark:text-ink-50/65">
        Saving up for irregular expenses? Your{" "}
        <Link href="/app/budget" className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
          sinking funds
        </Link>{" "}
        on the Budget page handle those — goals here are best for big one-time targets like a
        down payment or emergency fund.
      </p>
    );
  }

  return null;
}
