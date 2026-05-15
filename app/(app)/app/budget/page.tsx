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
  const [year, mon] = activeMonth.split("-").map(Number);
  const monthStart  = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd    = new Date(year, mon, 0).toISOString().split("T")[0];
  const displayMonth = new Date(year, mon - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const supabase = await createClient();

  const [{ data: budgets }, { data: spendRows }, { data: allCategories }] = await Promise.all([
    supabase
      .from("budgets")
      .select("id, amount_cents, category_id, categories(id, name, icon, color, is_income)")
      .eq("month", monthStart),
    supabase
      .from("transactions")
      .select("category_id, amount_cents")
      .gte("date", monthStart)
      .lte("date", monthEnd)
      .gt("amount_cents", 0),
    supabase
      .from("categories")
      .select("id, name, icon, color, is_income")
      .eq("is_archived", false)
      .order("sort_order"),
  ]);

  const spendByCat: Record<string, number> = {};
  for (const row of spendRows ?? []) {
    if (row.category_id) spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
  }

  type BudgetRow = {
    id: string; amount_cents: number; category_id: string;
    categories: { id: string; name: string; icon: string; color: string; is_income: boolean } | null;
  };

  const expenseBudgets = ((budgets ?? []) as BudgetRow[]).filter(b => !b.categories?.is_income);
  const totalBudgeted  = expenseBudgets.reduce((s, b) => s + b.amount_cents, 0);
  const totalSpent     = expenseBudgets.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);
  const remaining      = totalBudgeted - totalSpent;

  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return { value, label };
  });

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Budget</p>
          <h1 className="text-2xl font-bold text-brand-black">{displayMonth}</h1>
        </div>
        <BudgetMonthPicker months={months} activeMonth={activeMonth} />
      </div>

      {/* Summary */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: "Budgeted",  value: totalBudgeted, color: "text-brand-black" },
          { label: "Spent",     value: totalSpent,    color: totalSpent > totalBudgeted ? "text-rose-600" : "text-brand-black" },
          { label: "Remaining", value: remaining,     color: remaining >= 0 ? "text-brand-green" : "text-rose-600" },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white rounded-2xl shadow-sm px-5 py-4">
            <p className="text-xs text-slate-500 mb-1">{label}</p>
            <p className={`text-xl font-bold ${color}`}>{fmt(Math.abs(value))}</p>
          </div>
        ))}
      </div>

      {/* Overall bar */}
      <div className="bg-white rounded-2xl shadow-sm px-6 py-4">
        <div className="flex justify-between text-xs text-slate-500 mb-2">
          <span>{fmt(totalSpent)} of {fmt(totalBudgeted)} spent</span>
          <span className={remaining < 0 ? "text-rose-600 font-semibold" : ""}>
            {remaining < 0 ? `${fmt(Math.abs(remaining))} over budget` : `${fmt(remaining)} remaining`}
          </span>
        </div>
        <div className="w-full bg-stone-100 rounded-full h-2.5">
          <div
            className={`h-2.5 rounded-full ${totalSpent > totalBudgeted ? "bg-rose-500" : "bg-brand-green"}`}
            style={{ width: `${totalBudgeted > 0 ? Math.min((totalSpent / totalBudgeted) * 100, 100) : 0}%` }}
          />
        </div>
      </div>

      {/* Editable category groups */}
      <BudgetEditor
        budgets={expenseBudgets}
        allCategories={allCategories ?? []}
        spendByCat={spendByCat}
        month={activeMonth}
        monthStart={monthStart}
      />
    </div>
  );
}
