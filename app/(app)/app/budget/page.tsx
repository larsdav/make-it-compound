import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import BudgetMonthPicker from "./BudgetMonthPicker";
import BudgetEditor from "./BudgetEditor";
import HelpHint from "@/components/ui/HelpHint";

export const metadata: Metadata = {
  title: "Budget",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default async function BudgetPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const { month } = await searchParams;
  const now = new Date();
  const activeMonth = month ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [year, mon] = activeMonth.split("-").map(Number) as [number, number];
  const monthStart  = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd    = new Date(year, mon, 0).toISOString().split("T")[0]!;
  const displayMonth = new Date(year, mon - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  // Last month for comparison
  const prevDate       = new Date(year, mon - 2, 1);
  const prevMonthStart = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}-01`;
  const prevMonthEnd   = new Date(prevDate.getFullYear(), prevDate.getMonth() + 1, 0).toISOString().split("T")[0]!;

  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();

  type RawBudget = { id: string; user_id: string; amount_cents: number; category_id: string; rollover: number };
  type SpendRow = { category_id: string | null; amount_cents: number };

  // Budgets are household-shared (migration 0010). Transactions are
  // user-scoped so household spending sums across members but each
  // person's transactions are still attributable.
  const scope    = await getHouseholdReadScope(user.id, env);
  const tSc      = householdScopeSql(scope, "user_id");
  const pSc      = householdScopeSql(scope, "user_id");
  const { householdId } = await getHouseholdKey(user.id, env);
  const budgetScope = sharedResourceWhere(householdId, user.id);

  // Previous-month budget rows (needed to compute rollover credits for
  // any current-month rows with rollover=1). Same scope helper so a
  // household's previous-month budget is visible to all members.
  const prevBudgetScope = sharedResourceWhere(householdId, user.id);

  // Transfer-category exclusion: keep account-to-account transfers out of
  // every spending aggregate so a $5k savings move doesn't show up as a
  // $5k red bar against your Other budget.
  const transferIds = await getTransferCategoryIds(user.id, env);
  const xSc         = transferExclusionClause(transferIds);

  // Categories from KV cache. Budgets + spend stay in D1 (per-month data).
  const [rawBudgetsRes, spendRowsRes, allCategories, prevSpendRowsRes, prevBudgetsRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, amount_cents, category_id, rollover
         FROM budgets WHERE ${budgetScope.sql} AND month = ?`,
      )
      .bind(...budgetScope.binds, monthStart)
      .all<RawBudget>(),
    env.DB_LEDGER
      .prepare(
        `SELECT category_id, amount_cents FROM transactions
         WHERE ${tSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
      )
      .bind(...tSc.binds, monthStart, monthEnd, ...xSc.binds)
      .all<SpendRow>(),
    getCategoriesForScope(scope.userIds, env),
    env.DB_LEDGER
      .prepare(
        `SELECT category_id, amount_cents FROM transactions
         WHERE ${pSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}`,
      )
      .bind(...pSc.binds, prevMonthStart, prevMonthEnd, ...xSc.binds)
      .all<SpendRow>(),
    env.DB_CORE
      .prepare(
        `SELECT category_id, amount_cents, rollover
         FROM budgets WHERE ${prevBudgetScope.sql} AND month = ?`,
      )
      .bind(...prevBudgetScope.binds, prevMonthStart)
      .all<{ category_id: string; amount_cents: number; rollover: number }>(),
  ]);

  const catById = new Map(allCategories.map((c) => [c.id, c]));

  // Rollover credit: for each category where the user had a budget last
  // month AND that budget had rollover=1, carry forward the leftover
  // (budget - actual spend, floored at 0). Overspending NEVER carries
  // forward as a debt — that punishes the user for a one-off splurge.
  const prevSpendByCatLocal: Record<string, number> = {};
  for (const row of prevSpendRowsRes.results ?? []) {
    if (row.category_id) {
      prevSpendByCatLocal[row.category_id] = (prevSpendByCatLocal[row.category_id] ?? 0) + row.amount_cents;
    }
  }
  const rolloverCredit: Record<string, number> = {};
  for (const pb of prevBudgetsRes.results ?? []) {
    if (pb.rollover !== 1) continue;
    const spent = prevSpendByCatLocal[pb.category_id] ?? 0;
    const leftover = pb.amount_cents - spent;
    if (leftover > 0) rolloverCredit[pb.category_id] = leftover;
  }

  // Budgets are household-shared: every member sees + edits the same
  // rows. (Pre-migration solo users keep their own rows by virtue of
  // household_id IS NULL in sharedResourceWhere.)
  const budgets = (rawBudgetsRes.results ?? []).map((b) => ({
    id: b.id,
    amount_cents: b.amount_cents,
    category_id: b.category_id,
    rollover: b.rollover === 1,
    rollover_cents: rolloverCredit[b.category_id] ?? 0,
    categories: catById.get(b.category_id) ?? null,
  }));
  const spendRows = spendRowsRes.results ?? [];
  const prevSpendRows = prevSpendRowsRes.results ?? [];

  const spendByCat: Record<string, number> = {};
  for (const row of spendRows) {
    if (row.category_id && row.amount_cents > 0) {
      spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
    }
  }

  // Last month's spend per category
  const prevSpendByCat: Record<string, number> = {};
  for (const row of prevSpendRows) {
    if (row.category_id) {
      prevSpendByCat[row.category_id] = (prevSpendByCat[row.category_id] ?? 0) + row.amount_cents;
    }
  }

  const expenseBudgets = budgets.filter((b) => !b.categories?.is_income);
  const incomeBudgets  = budgets.filter((b) => b.categories?.is_income);

  const incomeByCat: Record<string, number> = {};
  for (const row of spendRows) {
    if (!row.category_id) continue;
    const cat = catById.get(row.category_id);
    if (cat?.is_income) {
      incomeByCat[row.category_id] = (incomeByCat[row.category_id] ?? 0) + Math.abs(row.amount_cents);
    }
  }

  // totalBudgeted includes carried-over credit so the user sees their
  // actual available envelope. totalSpent unchanged. remaining accounts
  // for both — a $500 budget + $40 rolled over + $200 spent = $340 left.
  const totalBudgeted = expenseBudgets.reduce(
    (s, b) => s + b.amount_cents + b.rollover_cents,
    0,
  );
  const totalSpent    = expenseBudgets.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);
  const remaining     = totalBudgeted - totalSpent;
  const totalIncome   = Object.values(incomeByCat).reduce((s, v) => s + v, 0);

  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return { value, label };
  });

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">
            Budget
            <HelpHint label="How budgets work" side="bottom">
              Each category gets a monthly limit. Spending counts toward it automatically as
              transactions land. Toggle <em>rollover</em> on a row to carry any unspent
              balance forward to next month — useful for irregular categories like car
              maintenance or holiday gifts.
            </HelpHint>
          </p>
          <h1 className="text-2xl font-bold text-brand-black dark:text-white">{displayMonth}</h1>
        </div>
        <BudgetMonthPicker months={months} activeMonth={activeMonth} />
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Budgeted",  value: totalBudgeted, color: "text-brand-black dark:text-white" },
          { label: "Spent",     value: totalSpent,    color: totalSpent > totalBudgeted ? "text-rose-600" : "text-brand-black dark:text-white" },
          { label: "Remaining", value: remaining,     color: remaining >= 0 ? "text-brand-green" : "text-rose-600" },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-3 py-3 sm:px-5 sm:py-4">
            <p className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 mb-0.5 sm:mb-1">{label}</p>
            <p className={`text-base sm:text-xl font-bold truncate ${color}`}>{fmt(Math.abs(value))}</p>
          </div>
        ))}
      </div>

      <BudgetEditor
        budgets={expenseBudgets}
        incomeBudgets={incomeBudgets}
        allCategories={allCategories}
        spendByCat={spendByCat}
        prevSpendByCat={prevSpendByCat}
        incomeByCat={incomeByCat}
        totalBudgeted={totalBudgeted}
        totalSpent={totalSpent}
        totalIncome={totalIncome}
        month={activeMonth}
        monthStart={monthStart}
      />
    </div>
  );
}
