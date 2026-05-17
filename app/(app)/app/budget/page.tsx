import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import BudgetMonthPicker from "./BudgetMonthPicker";
import BudgetEditor from "./BudgetEditor";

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

  const supabase = await createClient();

  const [
    { data: budgets },
    { data: spendRows },
    { data: allCategories },
    { data: prevSpendRows },
  ] = await Promise.all([
    supabase
      .from("budgets")
      .select("id, amount_cents, category_id, rollover, categories(id, name, icon, color, is_income)")
      .eq("month", monthStart),
    supabase
      .from("transactions")
      .select("category_id, amount_cents")
      .gte("date", monthStart)
      .lte("date", monthEnd),
    supabase
      .from("categories")
      .select("id, name, icon, color, is_income")
      .eq("is_archived", false)
      .order("sort_order"),
    // Last month's actual spend for comparison
    supabase
      .from("transactions")
      .select("category_id, amount_cents")
      .gte("date", prevMonthStart)
      .lte("date", prevMonthEnd)
      .gt("amount_cents", 0),
  ]);

  const spendByCat: Record<string, number> = {};
  for (const row of spendRows ?? []) {
    if (row.category_id && row.amount_cents > 0) {
      spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
    }
  }

  // Last month's spend per category
  const prevSpendByCat: Record<string, number> = {};
  for (const row of prevSpendRows ?? []) {
    if (row.category_id) {
      prevSpendByCat[row.category_id] = (prevSpendByCat[row.category_id] ?? 0) + row.amount_cents;
    }
  }

  type BudgetRow = {
    id: string; amount_cents: number; category_id: string; rollover: boolean;
    categories: { id: string; name: string; icon: string; color: string; is_income: boolean } | null;
  };

  const expenseBudgets = ((budgets ?? []) as unknown as BudgetRow[]).filter(b => !b.categories?.is_income);
  const incomeBudgets  = ((budgets ?? []) as unknown as BudgetRow[]).filter(b => b.categories?.is_income);

  const incomeByCat: Record<string, number> = {};
  for (const row of spendRows ?? []) {
    const cat = allCategories?.find(c => c.id === row.category_id);
    if (row.category_id && cat?.is_income) {
      incomeByCat[row.category_id] = (incomeByCat[row.category_id] ?? 0) + Math.abs(row.amount_cents);
    }
  }

  // totalBudgeted = sum of budgeted expense categories
  // totalSpent = sum of actual spend in those same budgeted categories
  const totalBudgeted = expenseBudgets.reduce((s, b) => s + b.amount_cents, 0);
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
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Budget</p>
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
        allCategories={allCategories ?? []}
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
