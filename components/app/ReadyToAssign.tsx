/**
 * "Ready to assign" banner — the give-every-dollar-a-job reframe (YNAB's core
 * ritual). Turns the budget page from a passive month-end report into an
 * active planning surface: how much of this month's income hasn't been handed
 * to a category yet.
 *
 * Pure presentational server component. The math is done on the page from
 * totals it already computes (income transactions this month − sum of budget
 * limits incl. rollover credit). Three states:
 *   • positive  → unassigned dollars waiting for a job (the nudge)
 *   • zero      → everything's assigned (the win)
 *   • negative  → over-assigned vs income (gentle trim prompt)
 */

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    Math.abs(cents) / 100,
  );
}

export default function ReadyToAssign({
  incomeCents,
  receivedCents,
  budgetedCents,
}: {
  /** Budgetable income — expected for the month (recurring + planned), or
   *  actual landed income for historical months. The "give every dollar a
   *  job" target. */
  incomeCents: number;
  /** Income that has actually landed so far this month. When it's less than
   *  `incomeCents`, the banner shows an "expecting … · … received" line so the
   *  user knows part of what they're assigning hasn't arrived yet. */
  receivedCents?: number;
  budgetedCents: number;
}) {
  // Show the banner whenever there's budgetable income (now including expected
  // income, so day-1 allocation works) OR an existing budget. The old
  // "wait for income to land" suppression is gone — surfacing expected income
  // on day 1 is the whole point.
  if (incomeCents <= 0 && budgetedCents <= 0) return null;

  const leftToAssign = incomeCents - budgetedCents;

  // Reconciliation hint: part of the budgetable figure is still expected,
  // not yet received. Only meaningful when received is a smaller, non-negative
  // slice of the budgetable total.
  const showReconcile =
    receivedCents !== undefined &&
    receivedCents >= 0 &&
    receivedCents < incomeCents;

  let tone: "positive" | "zero" | "negative";
  if (leftToAssign > 0) tone = "positive";
  else if (leftToAssign === 0) tone = "zero";
  else tone = "negative";

  const styles = {
    positive: "border-brand-green/30 bg-brand-green/5 dark:bg-brand-green/10",
    zero: "border-brand-green/30 bg-brand-green/5 dark:bg-brand-green/10",
    negative: "border-rose-300/60 bg-rose-50 dark:border-rose-900/50 dark:bg-rose-950/30",
  }[tone];

  const amountColor = tone === "negative" ? "text-rose-600 dark:text-rose-400" : "text-brand-green";

  return (
    <div
      className={`rounded-2xl border px-5 py-4 ${styles}`}
      role="status"
      aria-label="Money left to assign this month"
    >
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {tone === "negative" ? "Over-assigned" : "Ready to assign"}
          </p>
          <p className={`text-2xl font-bold ${amountColor}`}>
            {tone === "negative" ? "−" : ""}
            {fmt(leftToAssign)}
          </p>
          {showReconcile && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Expecting {fmt(incomeCents)} this month · {fmt(receivedCents!)} received
              so far
            </p>
          )}
        </div>
        <p className="max-w-[55%] text-right text-sm text-slate-600 dark:text-slate-300">
          {tone === "positive" &&
            "Give every dollar a job — assign what's left to a category below."}
          {tone === "zero" && "🎯 Every dollar has a job. That's a finished budget."}
          {tone === "negative" &&
            "You've assigned more than this month's income. Trim a category to balance."}
        </p>
      </div>
    </div>
  );
}
