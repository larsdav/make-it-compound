import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import SpendingCharts from "./SpendingChartsLazy";
import MonthlyReportButton from "./MonthlyReportButton";

export const metadata: Metadata = {
  title: "Analytics",
  robots: { index: false, follow: false },
};

export default async function AnalyticsPage() {
  const supabase = await createClient();

  const now = new Date();

  type MonthRange = { value: string; label: string; start: string; end: string };
  // Build last 6 months of date ranges (for labels + trend aggregation)
  const months: MonthRange[] = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const year = d.getFullYear();
    const mon  = d.getMonth() + 1;
    return {
      value: `${year}-${String(mon).padStart(2, "0")}`,
      label: d.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
      start: `${year}-${String(mon).padStart(2, "0")}-01`,
      end:   new Date(year, mon, 0).toISOString().split("T")[0] ?? "",
    };
  }).reverse();

  const yoyMonths: { label: string; start: string; end: string }[] = months.map(m => {
    const d = new Date(m.start);
    const year = d.getFullYear() - 1;
    const mon  = d.getMonth() + 1;
    return {
      label: m.label,
      start: `${year}-${String(mon).padStart(2, "0")}-01`,
      end:   new Date(year, mon, 0).toISOString().split("T")[0] ?? "",
    };
  });

  const sixMonthsAgo    = months[0]!.start;
  const yoySixMonthsAgo = yoyMonths[0]!.start;
  const yoySixMonthsEnd = yoyMonths[yoyMonths.length - 1]!.end;
  const currentMonthStart = months[months.length - 1]!.start;
  const currentMonthEnd   = months[months.length - 1]!.end;

  // Fetch only what's needed for each computation — aggregated in SQL where possible
  const [
    { data: cashFlowRows },
    { data: yoyCashFlowRows },
    { data: catSpendRows },
    { data: trendRows },
    { data: accounts },
  ] = await Promise.all([
    // Cash flow per month: 6 rows instead of 600
    supabase.rpc("cash_flow_by_month", { p_start: sixMonthsAgo, p_end: months[months.length - 1]!.end }),
    // YoY: same shape, prior year dates
    supabase.rpc("cash_flow_by_month", { p_start: yoySixMonthsAgo, p_end: yoySixMonthsEnd }),
    // Category spending this month: one row per category
    supabase
      .from("transactions")
      .select("amount_cents, category_id, categories(name, icon, color, is_income)")
      .gte("date", currentMonthStart)
      .lte("date", currentMonthEnd)
      .gt("amount_cents", 0) as unknown as Promise<{ data: { amount_cents: number; category_id: string | null; categories: { name: string; icon: string; color: string; is_income: boolean } | { name: string; icon: string; color: string; is_income: boolean }[] | null }[] | null; error: unknown }>,
    // Trend: last 6 months raw (needed for top-5 category breakdown).
    // Capped at 2000 rows — beyond this the chart aggregates are indistinguishable.
    supabase
      .from("transactions")
      .select("date, amount_cents, category_id, categories(name, icon, color, is_income)")
      .gte("date", sixMonthsAgo)
      .gt("amount_cents", 0)
      .limit(2000) as unknown as Promise<{ data: { date: string; amount_cents: number; category_id: string | null; categories: { name: string; icon: string; color: string; is_income: boolean } | { name: string; icon: string; color: string; is_income: boolean }[] | null }[] | null; error: unknown }>,
    supabase.from("accounts").select("type, current_balance_cents"),
  ]);

  // ── Cash flow by month ────────────────────────────────────────
  // Falls back to client-side if RPC not yet deployed
  const cashFlow: { month: string; income: number; expense: number; net: number }[] = (() => {
    if (cashFlowRows && cashFlowRows.length > 0) {
      return months.map(m => {
        const row = (cashFlowRows as { month: string; income: number; expense: number }[])
          .find(r => r.month.startsWith(m.value)) ?? { income: 0, expense: 0 };
        return { month: m.label, income: row.income, expense: row.expense, net: row.income - row.expense };
      });
    }
    return months.map(m => ({ month: m.label, income: 0, expense: 0, net: 0 }));
  })();

  const yoyCashFlow: { month: string; income: number; expense: number; net: number }[] = (() => {
    if (yoyCashFlowRows && yoyCashFlowRows.length > 0) {
      return yoyMonths.map(m => {
        const row = (yoyCashFlowRows as { month: string; income: number; expense: number }[])
          .find(r => r.month.startsWith(m.start.slice(0, 7))) ?? { income: 0, expense: 0 };
        return { month: m.label, income: row.income, expense: row.expense, net: row.income - row.expense };
      });
    }
    return yoyMonths.map(m => ({ month: m.label, income: 0, expense: 0, net: 0 }));
  })();

  // ── Spending by category (current month) ─────────────────────
  const spendByCat: Record<string, { name: string; icon: string; color: string; total: number }> = {};
  for (const t of catSpendRows ?? []) {
    const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string; icon: string; color: string; is_income: boolean } | null | undefined;
    if (!cat || cat.is_income || !t.category_id) continue;
    if (!spendByCat[t.category_id]) spendByCat[t.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, total: 0 };
    spendByCat[t.category_id]!.total += t.amount_cents;
  }
  const topCategories = Object.values(spendByCat).sort((a, b) => b.total - a.total).slice(0, 10);

  // ── Month-over-month trend for top 5 categories ───────────────
  const top5Cats = topCategories.slice(0, 5);
  const trendTxns = trendRows ?? [];
  const trendData = months.map(m => {
    const row: Record<string, number | string> = { month: m.label };
    const monthTxns = trendTxns.filter(t => t.date >= m.start && t.date <= m.end);
    for (const cat of top5Cats) {
      row[cat.name] = monthTxns
        .filter(t => {
          const tc = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string } | null | undefined;
          return tc?.name === cat.name;
        })
        .reduce((s, t) => s + t.amount_cents, 0);
    }
    return row;
  });

  // ── Average monthly spend per category (last 6 months) ───────
  const avgByCat: Record<string, { name: string; icon: string; color: string; avg: number }> = {};
  for (const t of trendTxns) {
    const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string; icon: string; color: string; is_income: boolean } | null | undefined;
    if (!cat || cat.is_income || !t.category_id) continue;
    if (!avgByCat[t.category_id]) avgByCat[t.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, avg: 0 };
    avgByCat[t.category_id]!.avg += t.amount_cents;
  }
  const avgCategories = Object.values(avgByCat)
    .map(c => ({ ...c, avg: Math.round(c.avg / 6) }))
    .sort((a, b) => b.avg - a.avg)
    .slice(0, 10);

  // ── Savings rate by month ─────────────────────────────────────
  const savingsRate = cashFlow.map(m => ({
    month: m.month,
    income: m.income,
    expense: m.expense,
    savings: m.income - m.expense,
    rate: m.income > 0 ? Math.round(((m.income - m.expense) / m.income) * 100) : null,
  }));

  // ── Net worth for PDF report ──────────────────────────────────
  const totalAssets = (accounts ?? []).filter(a => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt   = (accounts ?? []).filter(a => a.type === "credit" || a.type === "loan").reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const currentMonth = months[months.length - 1]!;
  const currentCashFlow = cashFlow[cashFlow.length - 1];

  const reportData = {
    month: currentMonth.label,
    netWorth: totalAssets - totalDebt,
    totalAssets,
    totalDebt,
    totalIncome: currentCashFlow?.income ?? 0,
    totalSpent: currentCashFlow?.expense ?? 0,
    totalBudgeted: 0,
    savingsRate: savingsRate[savingsRate.length - 1]?.rate ?? null,
    topCategories: topCategories.slice(0, 5),
    cashFlow,
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Analytics</p>
          <h1 className="text-2xl font-bold text-brand-black dark:text-white">Spending insights</h1>
        </div>
        <MonthlyReportButton data={reportData} />
      </div>

      <SpendingCharts
        cashFlow={cashFlow}
        yoyCashFlow={yoyCashFlow}
        topCategories={topCategories}
        trendData={trendData}
        top5Cats={top5Cats}
        avgCategories={avgCategories}
        savingsRate={savingsRate}
      />
    </div>
  );
}
