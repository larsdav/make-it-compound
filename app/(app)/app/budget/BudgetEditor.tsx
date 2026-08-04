"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { upsertBudgets, deleteBudget, copyLastMonthBudget, toggleBudgetRollover, getBudgetCategoryTransactions } from "@/app/(app)/actions";
import CoverFromCategoryModal from "./CoverFromCategoryModal";
import type { FlowRole } from "@/lib/categories/flow-role";
import { groupBudgetRows } from "@/lib/budget/grouping";
import type { MonthPace } from "@/lib/budget/month-pace";
import { fmtCents as fmt } from "@/lib/format";
import AddBudgetRow from "./AddBudgetRow";
import InlineAmount from "./InlineAmount";
import BudgetRowMenu from "./BudgetRowMenu";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";
import ProgressBar from "@/components/ui/ProgressBar";
import CollapsibleSection from "@/components/ui/CollapsibleSection";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

type BudgetRow = {
  id: string;
  amount_cents: number;
  category_id: string;
  rollover: boolean;
  /** Carried over from prior month's unspent balance (rollover=true). 0
   *  for fresh budgets or new categories. Displayed as a "+$X carried"
   *  badge on the row. */
  rollover_cents: number;
  categories: { id: string; name: string; icon: string | null; color: string | null; is_income: boolean; flow_role?: FlowRole | null } | null;
};

type Category = {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
  is_income: boolean;
  flow_role?: FlowRole | null;
};

interface Props {
  budgets: BudgetRow[];
  incomeBudgets: BudgetRow[];
  allCategories: Category[];
  spendByCat: Record<string, number>;
  prevSpendByCat: Record<string, number>;
  incomeByCat: Record<string, number>;
  totalBudgeted: number;
  totalSpent: number;
  /** Month-pace framing for the overall bar (computed server-side from the
   *  same totals — lib/budget/month-pace). Null when viewing a past month,
   *  where pace is meaningless. */
  pace: MonthPace | null;
  month: string; // "2025-05"
  monthStart: string; // "2025-05-01"
  /** Deep-link target: when an overspend alert links to `?cover=<categoryId>`,
   *  the cover modal opens automatically for that row on mount. */
  coverCategoryId?: string;
  /** True when the page already renders the primary editable "monthly
   *  income" card (the method's IncomeSection, via BudgetTargetsSection) —
   *  in that case this component's own per-category income breakdown
   *  demotes to a compact, collapsed-by-default subsection instead of a
   *  full competing "Income" card. Nothing about the income editing itself
   *  changes — same rows, same actions, just collapsed by default. Defaults
   *  to false (today's full-card behavior) for any caller that doesn't pass it. */
  compactIncomeCard?: boolean;
}

export default function BudgetEditor({ budgets, incomeBudgets, allCategories, spendByCat, prevSpendByCat, incomeByCat, totalBudgeted, totalSpent, pace, month, monthStart, coverCategoryId, compactIncomeCard = false }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Cover-from-category modal state — open when the user taps "Cover" on
  // an overspent row. Holds the destination row + suggested shortage.
  // Deep-link open: an overspend alert routes to `/app/budget?cover=<categoryId>`.
  // Derived as the initial modal state (lazy initializer, runs once on mount) so
  // the cover modal is already open when the user lands from the alert. No-op when
  // the param is absent, the row is missing, or it isn't actually over (the alert
  // may have raced a refund).
  const [coverTarget, setCoverTarget] = useState<{ row: BudgetRow; shortCents: number; spentCents: number } | null>(() => {
    if (!coverCategoryId) return null;
    const row = budgets.find((b) => b.category_id === coverCategoryId && !b.categories?.is_income);
    if (!row) return null;
    const spent = spendByCat[coverCategoryId] ?? 0;
    const shortCents = spent - (row.amount_cents + (row.rollover_cents ?? 0));
    if (shortCents <= 0) return null;
    return { row, shortCents, spentCents: spent };
  });

  const budgetedCatIds = new Set(budgets.map(b => b.category_id));
  const incomeBudgetedCatIds = new Set(incomeBudgets.map(b => b.category_id));
  const unbudgetedCats = allCategories.filter(c => !c.is_income && !budgetedCatIds.has(c.id));
  const unbudgetedIncomeCats = allCategories.filter(c => c.is_income && !incomeBudgetedCatIds.has(c.id));

  type DrillTxn = { id: string; date: string; name: string; merchant_name: string | null; amount_cents: number };
  const [openDrill, setOpenDrill] = useState<string | null>(null);
  const [drillData, setDrillData] = useState<Record<string, DrillTxn[]>>({});
  const [drillLoading, setDrillLoading] = useState<Record<string, boolean>>({});

  async function toggleDrill(categoryId: string) {
    if (openDrill === categoryId) { setOpenDrill(null); return; }
    setOpenDrill(categoryId);
    if (drillData[categoryId]) return;
    setDrillLoading(p => ({ ...p, [categoryId]: true }));
    const [yr, mo] = (month as string).split("-").map(Number) as [number, number];
    const monthEnd = new Date(yr, mo, 0).toISOString().split("T")[0]!;
    let result: Awaited<ReturnType<typeof getBudgetCategoryTransactions>>;
    try {
      result = await getBudgetCategoryTransactions(categoryId, monthStart, monthEnd);
    } catch (err) {
      // Server action threw — clear the loading flag so the drill-down doesn't
      // spin on "Loading transactions…" forever.
      setDrillLoading(p => ({ ...p, [categoryId]: false }));
      toastActionError(err, "Couldn't load transactions. Please try again.");
      return;
    }
    setDrillLoading(p => ({ ...p, [categoryId]: false }));
    setDrillData(p => ({ ...p, [categoryId]: result.data }));
  }

  // Inline per-row save. Each editable amount commits on its own (no global
  // "Save budget" step) — optimistic display lives in <InlineAmount>; this
  // just persists + revalidates and bubbles any error string back so the field
  // can revert.
  async function handleSaveAmount(categoryId: string, amountCents: number): Promise<string | void> {
    let result: Awaited<ReturnType<typeof upsertBudgets>>;
    try {
      result = await upsertBudgets([{ category_id: categoryId, month: monthStart, amount_cents: amountCents }]);
    } catch (err) {
      // Returning a string is what makes <InlineAmount> revert the field — a
      // thrown save previously returned undefined, so the row kept showing the
      // new amount as though it had persisted.
      logClientError("budget.save_amount_failed", err, { module: "app.budget-editor" });
      return toastActionError(err, "Couldn't save that amount. Check your connection and try again.");
    }
    if (result.error) { toast.error(result.error); return result.error; }
    router.refresh();
  }

  async function handleDelete(id: string) {
    let result: Awaited<ReturnType<typeof deleteBudget>>;
    try {
      result = await deleteBudget(id);
    } catch (err) {
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    toast.success("Budget removed");
    router.refresh();
  }

  async function handleToggleRollover(id: string, current: boolean) {
    let result: Awaited<ReturnType<typeof toggleBudgetRollover>>;
    try {
      result = await toggleBudgetRollover(id, !current);
    } catch (err) {
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    if (result?.error) { toast.error(result.error); return; }
    toast.success(current ? "Rollover disabled" : "Rollover enabled");
    router.refresh();
  }

  // Build groups — name-based buckets + a flow_role-matched "Future / wealth"
  // section (rename-proof). See lib/budget/grouping for the rationale + tests.
  const finalGroups = groupBudgetRows(budgets);

  const remaining = totalBudgeted - totalSpent;

  const noBudgetsYet = budgets.length === 0 && incomeBudgets.length === 0;

  return (
    <div className="space-y-3">
      {error && <Alert variant="danger">{error}</Alert>}

      {/* First-time empty state. Explains the mental model + points at the add
          form below. Hidden once any category is added. */}
      {noBudgetsYet && (
        <Card bordered className="px-6 py-7 text-center">
          <div className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-4 text-2xl" aria-hidden="true">📊</div>
          <p className="text-base font-semibold text-brand-black dark:text-ink-50 mb-1">No budget for {new Date(monthStart + "T12:00:00").toLocaleDateString("en-US", { month: "long" })} yet</p>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5 max-w-md mx-auto leading-relaxed">
            Give every dollar a job. Pick a few categories you care about — rent, groceries,
            one fun category — and set a monthly limit. Compound tracks spending against each
            limit automatically.
          </p>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              const el = document.getElementById("add-cat-row-select");
              el?.scrollIntoView({ behavior: "smooth", block: "center" });
              (el as HTMLSelectElement | null)?.focus();
            }}
            leadingIcon={<span className="text-lg leading-none" aria-hidden="true">+</span>}
          >
            Build your first budget
          </Button>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-3">
            …or use <span className="font-medium">Copy last month</span> below if you already had one.
          </p>
        </Card>
      )}

      {/* Income section. The "ready to assign" reframe lives in the
          <ReadyToAssign> banner on the page (single source of truth) so the
          unassigned-income figure can't disagree with itself. Each expected
          amount is tap-to-edit in place.

          When the page already shows the primary editable "monthly income"
          card above (compactIncomeCard), this collapses to a compact,
          closed-by-default subsection instead of a second full-width
          "Income" card — same rows/actions inside, just deprioritized so the
          two don't read as duplicate income surfaces. */}
      {(incomeBudgets.length > 0 || unbudgetedIncomeCats.length > 0) && (() => {
        const totalReceived = Object.values(incomeByCat).reduce((s, v) => s + v, 0);
        const totalExpected = incomeBudgets.reduce((s, b) => s + b.amount_cents, 0);
        const rows = (
          <div className="divide-y divide-stone-50 dark:divide-white/8">
            {incomeBudgets.map(b => {
              const cat = b.categories!;
              const received = incomeByCat[b.category_id] ?? 0;
              const pct = b.amount_cents > 0 ? Math.min((received / b.amount_cents) * 100, 100) : 0;
              return (
                <div key={b.id} className="px-6 py-4">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2.5">
                      <span className="text-lg w-6 text-center">{cat.icon}</span>
                      <span className="text-sm font-medium text-brand-black dark:text-ink-50">{cat.name}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-brand-green dark:text-emerald-400">{fmt(received)}</span>
                      <span className="text-gray-300 dark:text-ink-50/40 text-sm">/</span>
                      <InlineAmount
                        valueCents={b.amount_cents}
                        ariaLabel={`Expected income for ${cat.name}`}
                        onSave={(c) => handleSaveAmount(b.category_id, c)}
                      />
                      <BudgetRowMenu categoryName={cat.name} onDelete={() => handleDelete(b.id)} />
                    </div>
                  </div>
                  <ProgressBar value={pct} height="sm" aria-label={`${cat.name} progress`} />
                </div>
              );
            })}
            {unbudgetedIncomeCats.length > 0 && (
              <div className="px-6 py-4 border-t border-stone-50 dark:border-white/8">
                <AddBudgetRow
                  categories={unbudgetedIncomeCats}
                  idPrefix="add-income-row"
                  categoryLabel="Income category"
                  categoryPlaceholder="Add income category…"
                  amountLabel="Expected income amount"
                  disabled={saving}
                  onAdd={async (categoryId, amountCents) => {
                    let result: Awaited<ReturnType<typeof upsertBudgets>>;
                    try {
                      result = await upsertBudgets([{ category_id: categoryId, month: monthStart, amount_cents: amountCents }]);
                    } catch (err) {
                      logClientError("budget.add_income_row_failed", err, { module: "app.budget-editor" });
                      return toastActionError(err, "Couldn't add that income line. Check your connection and try again.");
                    }
                    if (result.error) { toast.error(result.error); return result.error; }
                    router.refresh();
                  }}
                />
              </div>
            )}
          </div>
        );

        if (compactIncomeCard) {
          return (
            <CollapsibleSection
              title={
                <span className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">
                  Income by category
                </span>
              }
              trailing={
                <span className="flex items-center gap-2 text-xs text-gray-500 dark:text-ink-50/65">
                  <span className="font-semibold text-brand-green dark:text-emerald-400">{fmt(totalReceived)}</span>
                  <span>of {fmt(totalExpected)} expected</span>
                </span>
              }
              className="overflow-hidden"
              summaryPadding="compact"
              bodyClassName=""
            >
              {rows}
            </CollapsibleSection>
          );
        }

        return (
          <Card bordered className="overflow-hidden">
            <div className="flex items-center justify-between px-6 py-3.5 bg-emerald-50 dark:bg-emerald-950/30 border-b border-emerald-100 dark:border-emerald-900/40">
              <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-widest">Income</p>
              <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-ink-50/65">
                <span className="font-semibold text-brand-green dark:text-emerald-400">{fmt(totalReceived)}</span>
                <span>of {fmt(totalExpected)} expected</span>
              </div>
            </div>
            {rows}
          </Card>
        );
      })()}

      {/* 2. Overall remaining bar — pace-framed for the live month: a tick
          marks where "today" sits in the month, and the caption says whether
          spending is ahead of or behind the plan prorated to today (same
          arithmetic as the dashboard hero's meter). The fill color keeps its
          existing semantic (rose only when the whole budget is blown). */}
      <Card bordered className="px-6 py-4">
        <div className="flex justify-between text-xs text-gray-500 dark:text-ink-50/65 mb-2">
          <span>{fmt(totalSpent)} of {fmt(totalBudgeted)} spent</span>
          <span className={remaining < 0 ? "text-rose-600 font-semibold" : ""}>
            {remaining < 0 ? `${fmt(Math.abs(remaining))} over budget` : `${fmt(remaining)} remaining`}
          </span>
        </div>
        <div
          className="relative w-full bg-stone-100 dark:bg-ink-750 rounded-full h-2.5"
          role="progressbar"
          aria-label="Overall budget usage"
          aria-valuemin={0}
          aria-valuemax={totalBudgeted}
          aria-valuenow={Math.min(totalSpent, totalBudgeted)}
          aria-valuetext={`${fmt(totalSpent)} of ${fmt(totalBudgeted)} spent`}
        >
          <div
            className={`h-2.5 rounded-full ${totalSpent > totalBudgeted ? "bg-rose-500" : "bg-brand-green"}`}
            style={{ width: `${totalBudgeted > 0 ? Math.min((totalSpent / totalBudgeted) * 100, 100) : 0}%` }}
          />
          {pace && (
            <div
              className="absolute -inset-y-0.5 w-0.5 rounded bg-gray-500/70 dark:bg-ink-50/50"
              style={{ left: `${pace.monthElapsedPct}%` }}
              title={`Day ${pace.daysElapsed} of ${pace.daysInMonth}`}
            />
          )}
        </div>
        {pace && pace.paceDeltaCents !== null && (
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-2 tabular-nums">
            Day {pace.daysElapsed} of {pace.daysInMonth} ·{" "}
            {pace.paceDeltaCents === 0 ? (
              <span className="font-semibold text-brand-green dark:text-emerald-400">on pace</span>
            ) : (
              <span className={`font-semibold ${pace.paceDeltaCents > 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-green dark:text-emerald-400"}`}>
                {fmt(Math.abs(pace.paceDeltaCents))} {pace.paceDeltaCents > 0 ? "over" : "under"} pace
              </span>
            )}
            {(pace.remainingCents ?? 0) > 0 && (
              <> · ≈ {fmt(pace.perDayToStayOnPlanCents ?? 0)}/day stays on plan</>
            )}
          </p>
        )}
      </Card>

      {/* 3. Add category to budget */}
      {unbudgetedCats.length > 0 && (
        <Card bordered className="px-6 py-4">
          <p className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest mb-3" id="add-cat-label">Add category to budget</p>
          <AddBudgetRow
            categories={unbudgetedCats}
            idPrefix="add-cat-row"
            categoryLabel="Category"
            categoryPlaceholder="Select a category…"
            amountLabel="Budget amount"
            disabled={saving}
            onAdd={async (categoryId, amountCents) => {
              let result: Awaited<ReturnType<typeof upsertBudgets>>;
              try {
                result = await upsertBudgets([{ category_id: categoryId, month: monthStart, amount_cents: amountCents }]);
              } catch (err) {
                logClientError("budget.add_category_row_failed", err, { module: "app.budget-editor" });
                const msg = toastActionError(err, "Couldn't add that budget line. Check your connection and try again.");
                setError(msg);
                return msg;
              }
              if (result.error) { toast.error(result.error); setError(result.error); return result.error; }
              router.refresh();
            }}
          />
        </Card>
      )}

      {/* 4. Copy-last-month — only when there's nothing to start from. */}
      {noBudgetsYet && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="neutral"
            size="sm"
            onClick={async () => {
              setSaving(true); setError("");
              let result: Awaited<ReturnType<typeof copyLastMonthBudget>>;
              try {
                result = await copyLastMonthBudget(monthStart);
              } catch (err) {
                setSaving(false);
                const msg = "Couldn't reach the server. Please try again.";
                setError(toastActionError(err, msg));
                return;
              }
              setSaving(false);
              if (result.error) { toast.error(result.error); setError(result.error); }
              else { toast.success("Last month's budget copied"); router.refresh(); }
            }}
            disabled={saving}
            leadingIcon={
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
            }
          >
            Copy last month
          </Button>
        </div>
      )}

      {/* 5. Expense category groups */}
      {finalGroups.filter(g => g.rows.length > 0).map((group) => {
        const groupBudgeted = group.rows.reduce((s, b) => s + b.amount_cents, 0);
        const groupSpent    = group.rows.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);
        return (
          <Card key={group.label} bordered className="overflow-hidden">
            <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-ink-750 border-b border-stone-100 dark:border-white/5">
              <p className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">{group.label}</p>
              <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-ink-50/65">
                <span className="font-semibold text-brand-black dark:text-ink-50">{fmt(groupSpent)}</span>
                <span>of {fmt(groupBudgeted)}</span>
              </div>
            </div>
            <div className="divide-y divide-stone-50 dark:divide-white/8">
              {group.rows.map((b) => {
                const cat   = b.categories!;
                const spent = spendByCat[b.category_id] ?? 0;
                // Carryover from last month is treated as part of the budget
                // envelope this month — it increases the headroom before "over"
                // triggers. The editable amount itself is the raw limit.
                const budgetAmt = b.amount_cents + (b.rollover_cents ?? 0);
                const left      = budgetAmt - spent;
                const over      = spent > budgetAmt;
                const pct       = budgetAmt > 0 ? Math.min((spent / budgetAmt) * 100, 100) : 0;
                const prevSpent = prevSpendByCat[b.category_id];
                const delta     = prevSpent !== undefined ? spent - prevSpent : null;
                return (
                  <div key={b.id} className="px-6 py-4">
                    <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="text-lg w-6 text-center shrink-0">{cat.icon}</span>
                        <span className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{cat.name}</span>
                        {/* Show the rollover badge when the row has rollover
                            enabled OR when a credit was actually carried in
                            from last month. The carried credit can exist even
                            if THIS month's row has rollover=0 (e.g. it was
                            re-created via "Copy last month", which doesn't
                            preserve the flag) — so keying solely off
                            `b.rollover` would hide the "+$X carried" badge the
                            hint banner promises. */}
                        {(b.rollover || (b.rollover_cents ?? 0) > 0) && (
                          <span
                            className="text-xs font-medium text-brand-green bg-brand-green/10 px-1.5 py-0.5 rounded-md"
                            title={(b.rollover_cents ?? 0) > 0
                              ? `+${fmt(b.rollover_cents ?? 0)} carried from last month`
                              : "Unspent budget rolls forward each month"}
                          >
                            ↻{(b.rollover_cents ?? 0) > 0 ? ` +${fmt(b.rollover_cents ?? 0)} carried` : ""}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-sm font-semibold ${over ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>{fmt(spent)}</span>
                        <span className="text-gray-300 dark:text-ink-50/40 text-sm">/</span>
                        <InlineAmount
                          valueCents={b.amount_cents}
                          ariaLabel={`Budget for ${cat.name}`}
                          onSave={(c) => handleSaveAmount(b.category_id, c)}
                        />
                        <BudgetRowMenu
                          categoryName={cat.name}
                          rollover={b.rollover}
                          onToggleRollover={() => handleToggleRollover(b.id, b.rollover)}
                          onDelete={() => handleDelete(b.id)}
                        />
                      </div>
                    </div>
                    <ProgressBar value={pct} height="sm" fillClassName={over ? "bg-rose-500" : "bg-brand-green"} aria-label={`${cat.name} progress`} />
                    <div className="flex items-center justify-between mt-1.5">
                      <div className="flex items-center gap-2">
                        <p className={`text-xs ${over ? "text-rose-500 font-medium" : "text-gray-500 dark:text-ink-50/65"}`}>
                          {over ? `${fmt(Math.abs(left))} over` : `${fmt(left)} left`}
                        </p>
                        {over && (
                          <>
                            <button
                              type="button"
                              onClick={() => setCoverTarget({ row: b, shortCents: Math.abs(left), spentCents: spent })}
                              className="text-xs font-semibold text-brand-green hover:text-emerald-800 underline-offset-2 hover:underline transition-colors"
                            >
                              Cover →
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleDrill(b.category_id)}
                              className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 underline-offset-2 hover:underline transition-colors"
                            >
                              {openDrill === b.category_id ? "Hide" : "See why"}
                            </button>
                          </>
                        )}
                      </div>
                      {delta !== null && (
                        <p className={`text-xs ${delta === 0 ? "text-gray-500 dark:text-ink-50/65" : delta > 0 ? "text-rose-400" : "text-emerald-500"}`}>
                          {delta === 0
                            ? "same as last month"
                            : `${delta > 0 ? "+" : ""}${fmt(Math.abs(delta))} vs last month`}
                        </p>
                      )}
                    </div>

                    {/* Drill-down: transactions that drove the overspend */}
                    {openDrill === b.category_id && (
                      <div className="mt-3 pt-3 border-t border-stone-100 dark:border-white/5">
                        {drillLoading[b.category_id] ? (
                          <p className="text-xs text-gray-500 dark:text-ink-50/65 py-1">Loading transactions…</p>
                        ) : (drillData[b.category_id] ?? []).length === 0 ? (
                          <p className="text-xs text-gray-500 dark:text-ink-50/65 py-1">No transactions found.</p>
                        ) : (
                          <div className="space-y-0.5">
                            {(drillData[b.category_id] ?? []).map(t => (
                              <div key={t.id} className="flex items-center justify-between py-1.5 gap-3">
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs font-medium text-brand-black dark:text-ink-50 truncate">
                                    {t.merchant_name ?? t.name}
                                  </p>
                                  <p className="text-[10px] text-gray-500 dark:text-ink-50/65">{t.date}</p>
                                </div>
                                <p className="text-xs font-semibold text-rose-500 shrink-0 tabular-nums">{fmt(t.amount_cents)}</p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}

      {coverTarget && (
        <CoverFromCategoryModal
          open
          onClose={() => setCoverTarget(null)}
          toRow={coverTarget.row}
          // Candidates: every other expense budget row this month with > 0
          // budgeted. Exclude the destination itself + income rows.
          fromCandidates={budgets.filter(
            (b) => b.category_id !== coverTarget.row.category_id
              && b.amount_cents > 0
              && !b.categories?.is_income,
          )}
          defaultShortCents={coverTarget.shortCents}
          toSpentCents={coverTarget.spentCents}
          month={monthStart}
        />
      )}
    </div>
  );
}
