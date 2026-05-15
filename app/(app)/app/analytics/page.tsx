import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import SpendingCharts from "./SpendingCharts";

export const metadata: Metadata = {
  title: "Analytics",
  robots: { index: false, follow: false },
};

export default async function AnalyticsPage() {
  const supabase = await createClient();

  const now = new Date();

  // Build last 6 months of date ranges
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const year = d.getFullYear();
    const mon  = d.getMonth() + 1;
    return {
      value: `${year}-${String(mon).padStart(2, "0")}`,
      label: d.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
      start: `${year}-${String(mon).padStart(2, "0")}-01`,
      end:   new Date(year, mon, 0).toISOString().split("T")[0],
    };
  }).reverse();

  const sixMonthsAgo = months[0].start;

  const [{ data: transactions }, { data: categories }] = await Promise.all([
    supabase
      .from("transactions")
      .select("date, amount_cents, category_id, categories(name, icon, color, is_income)")
      .gte("date", sixMonthsAgo)
      .order("date"),
    supabase
      .from("categories")
      .select("id, name, icon, color, is_income")
      .eq("is_archived", false)
      .order("sort_order"),
  ]);

  const txns = transactions ?? [];

  // ── Cash flow by month ────────────────────────────────────────
  const cashFlow = months.map(m => {
    const monthTxns = txns.filter(t => t.date >= m.start && t.date <= m.end);
    const income  = monthTxns.filter(t => t.amount_cents < 0).reduce((s, t) => s + Math.abs(t.amount_cents), 0);
    const expense = monthTxns.filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0);
    return { month: m.label, income, expense, net: income - expense };
  });

  // ── Spending by category (current month) ─────────────────────
  const currentMonthStart = months[months.length - 1].start;
  const currentMonthEnd   = months[months.length - 1].end;
  const currentMonthTxns  = txns.filter(t => t.date >= currentMonthStart && t.date <= currentMonthEnd && t.amount_cents > 0);

  const spendByCat: Record<string, { name: string; icon: string; color: string; total: number }> = {};
  for (const t of currentMonthTxns) {
    const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string; icon: string; color: string; is_income: boolean } | null | undefined;
    if (!cat || cat.is_income || !t.category_id) continue;
    if (!spendByCat[t.category_id]) spendByCat[t.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, total: 0 };
    spendByCat[t.category_id].total += t.amount_cents;
  }
  const topCategories = Object.values(spendByCat)
    .sort((a, b) => b.total - a.total)
    .slice(0, 10);

  // ── Month-over-month by category (top 5) ─────────────────────
  const top5Cats = topCategories.slice(0, 5);
  const trendData = months.map(m => {
    const row: Record<string, number | string> = { month: m.label };
    const monthTxns = txns.filter(t => t.date >= m.start && t.date <= m.end && t.amount_cents > 0);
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
  for (const t of txns.filter(t => t.amount_cents > 0)) {
    const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string; icon: string; color: string; is_income: boolean } | null | undefined;
    if (!cat || cat.is_income || !t.category_id) continue;
    if (!avgByCat[t.category_id]) avgByCat[t.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, avg: 0 };
    avgByCat[t.category_id].avg += t.amount_cents;
  }
  const avgCategories = Object.values(avgByCat)
    .map(c => ({ ...c, avg: Math.round(c.avg / 6) }))
    .sort((a, b) => b.avg - a.avg)
    .slice(0, 10);

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-8 py-8 space-y-8">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Analytics</p>
        <h1 className="text-2xl font-bold text-brand-black">Spending insights</h1>
      </div>

      <SpendingCharts
        cashFlow={cashFlow}
        topCategories={topCategories}
        trendData={trendData}
        top5Cats={top5Cats}
        avgCategories={avgCategories}
      />
    </div>
  );
}
