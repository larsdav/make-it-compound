import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { upsertNetWorthSnapshot } from "@/app/(app)/actions";
import DashboardCharts from "./DashboardCharts";

export const metadata: Metadata = {
  title: "Dashboard",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function fmtDate(iso: string) {
  return new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export default async function AppDashboard() {
  const supabase = await createClient();
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd   = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0];
  const monthLabel = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  // Last 6 months for cash flow
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1).toISOString().split("T")[0];

  const [
    { data: accounts },
    { data: spendTxns },
    { data: incomeTxns },
    { data: budgets },
    { data: goals },
    { data: recentTxns },
    { data: allTxns },
    { data: snapshots },
  ] = await Promise.all([
    supabase.from("accounts").select("type, current_balance_cents"),
    supabase.from("transactions")
      .select("amount_cents, category_id, categories(name, icon, color)")
      .gte("date", monthStart).lte("date", monthEnd).gt("amount_cents", 0),
    supabase.from("transactions")
      .select("amount_cents")
      .gte("date", monthStart).lte("date", monthEnd).lt("amount_cents", 0),
    supabase.from("budgets").select("amount_cents, category_id").eq("month", monthStart),
    supabase.from("goals").select("name, type, target_amount_cents, current_amount_cents").eq("status", "active").limit(3),
    supabase.from("transactions")
      .select("id, date, name, merchant_name, amount_cents, categories(name, icon, color)")
      .order("date", { ascending: false }).order("created_at", { ascending: false }).limit(5),
    supabase.from("transactions")
      .select("date, amount_cents")
      .gte("date", sixMonthsAgo)
      .order("date"),
    supabase.from("net_worth_snapshots")
      .select("month, net_worth_cents, assets_cents, debts_cents")
      .order("month")
      .limit(13),
  ]);

  const hasData = (accounts ?? []).length > 0;

  const totalAssets = (accounts ?? [])
    .filter(a => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt = (accounts ?? [])
    .filter(a => a.type === "credit" || a.type === "loan")
    .reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth = totalAssets - totalDebt;

  // Capture today's snapshot (upsert so it only writes once per month)
  if (hasData) {
    await upsertNetWorthSnapshot(netWorth, totalAssets, totalDebt);
  }

  const totalSpent    = (spendTxns ?? []).reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome   = (incomeTxns ?? []).reduce((s, t) => s + Math.abs(t.amount_cents), 0);
  const totalBudgeted = (budgets ?? []).reduce((s, b) => s + b.amount_cents, 0);
  const budgetPct     = totalBudgeted > 0 ? Math.min((totalSpent / totalBudgeted) * 100, 100) : 0;
  const budgetOver    = totalSpent > totalBudgeted;

  // Top spending categories
  const catSpend: Record<string, { name: string; icon: string; color: string; total: number }> = {};
  for (const t of spendTxns ?? []) {
    if (!t.category_id) continue;
    const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string; icon: string; color: string } | null | undefined;
    if (!cat) continue;
    if (!catSpend[t.category_id]) catSpend[t.category_id] = { ...cat, total: 0 };
    catSpend[t.category_id].total += t.amount_cents;
  }
  const topCats = Object.values(catSpend).sort((a, b) => b.total - a.total).slice(0, 5);

  // Cash flow: last 6 months
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    return {
      label: d.toLocaleDateString("en-US", { month: "short" }),
      start: `${yr}-${String(mo).padStart(2, "0")}-01`,
      end:   new Date(yr, mo, 0).toISOString().split("T")[0],
    };
  });

  const cashFlow = months.map(m => {
    const txns = (allTxns ?? []).filter(t => t.date >= m.start && t.date <= m.end);
    const income  = txns.filter(t => t.amount_cents < 0).reduce((s, t) => s + Math.abs(t.amount_cents), 0);
    const expense = txns.filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0);
    return { month: m.label, income, expense };
  });

  // Net worth history for chart
  const netWorthHistory = (snapshots ?? []).map(s => ({
    month: new Date(s.month + "T12:00:00").toLocaleDateString("en-US", { month: "short", year: "2-digit" }),
    netWorth: s.net_worth_cents,
  }));

  if (!hasData) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-20 text-center">
        <div className="w-16 h-16 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-5">
          <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 21h18M5 21V10m4 11V10m6 11V10m4 11V10M3 10l9-7 9 7" />
          </svg>
        </div>
        <h1 className="text-2xl font-bold text-brand-black mb-2">Welcome to your portal</h1>
        <p className="text-slate-500 text-sm mb-8 max-w-md mx-auto">
          Your financial overview will appear here once your coach sets up your accounts.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href="/app/onboarding" className="inline-block bg-brand-green text-white font-semibold px-7 py-3 rounded-xl hover:bg-emerald-800 transition-colors text-sm">
            Get started →
          </Link>
          <Link href="/app/accounts" className="inline-block border border-brand-green text-brand-green font-semibold px-7 py-3 rounded-xl hover:bg-brand-green/5 transition-colors text-sm">
            Add accounts
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-8 py-8 space-y-6">

      {/* ── Net worth hero ── */}
      <div className="bg-brand-green rounded-2xl px-8 py-8 text-white">
        <p className="text-sm text-white/60 uppercase tracking-widest font-bold mb-1">Net Worth</p>
        <p className="text-5xl font-bold mb-4">{fmt(netWorth)}</p>
        <div className="flex flex-wrap gap-x-6 gap-y-3 text-sm">
          <div>
            <p className="text-white/60 mb-0.5">Assets</p>
            <p className="font-semibold">{fmt(totalAssets)}</p>
          </div>
          <div>
            <p className="text-white/60 mb-0.5">Debt</p>
            <p className="font-semibold">{fmt(totalDebt)}</p>
          </div>
          <div>
            <p className="text-white/60 mb-0.5">Income · {monthLabel}</p>
            <p className="font-semibold">{fmt(totalIncome)}</p>
          </div>
        </div>
      </div>

      {/* ── Charts row: net worth history + cash flow ── */}
      <DashboardCharts netWorthHistory={netWorthHistory} cashFlow={cashFlow} />

      {/* ── Month budget bar ── */}
      {totalBudgeted > 0 && (
        <div className="bg-white rounded-2xl shadow-sm px-6 py-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <p className="font-semibold text-brand-black text-sm">{monthLabel} spending</p>
              <p className="text-xs text-slate-400 mt-0.5">
                {fmt(totalSpent)} spent of {fmt(totalBudgeted)} budgeted
              </p>
            </div>
            <div className="text-right">
              <p className={`text-lg font-bold ${budgetOver ? "text-rose-600" : "text-brand-green"}`}>
                {budgetOver ? `${fmt(totalSpent - totalBudgeted)} over` : `${fmt(totalBudgeted - totalSpent)} left`}
              </p>
            </div>
          </div>
          <div className="w-full bg-stone-100 rounded-full h-2.5">
            <div
              className={`h-2.5 rounded-full transition-all ${budgetOver ? "bg-rose-500" : "bg-brand-green"}`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          <div className="flex justify-between text-xs text-slate-400 mt-1.5">
            <span>0%</span>
            <Link href="/app/budget" className="text-brand-green font-medium hover:text-brand-gold transition-colors">
              View budget →
            </Link>
            <span>100%</span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* ── Top categories ── */}
        {topCats.length > 0 && (
          <div className="bg-white rounded-2xl shadow-sm px-6 py-5">
            <div className="flex items-center justify-between mb-5">
              <p className="font-semibold text-brand-black">Top spending · {monthLabel}</p>
              <Link href="/app/transactions" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
                All transactions →
              </Link>
            </div>
            <div className="space-y-3">
              {topCats.map((cat) => {
                const barPct = Math.round((cat.total / topCats[0].total) * 100);
                return (
                  <div key={cat.name}>
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <span className="text-base w-6 text-center">{cat.icon}</span>
                        <span className="text-sm text-slate-700">{cat.name}</span>
                      </div>
                      <span className="text-sm font-semibold text-brand-black">{fmt(cat.total)}</span>
                    </div>
                    <div className="w-full bg-stone-100 rounded-full h-1.5">
                      <div className="h-1.5 rounded-full" style={{ width: `${barPct}%`, backgroundColor: cat.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Goals ── */}
        {(goals ?? []).length > 0 && (
          <div className="bg-white rounded-2xl shadow-sm px-6 py-5">
            <div className="flex items-center justify-between mb-5">
              <p className="font-semibold text-brand-black">Active goals</p>
              <Link href="/app/goals" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
                View all →
              </Link>
            </div>
            <div className="space-y-5">
              {(goals ?? []).map((g) => {
                const p = Math.min(Math.round((g.current_amount_cents / g.target_amount_cents) * 100), 100);
                return (
                  <div key={g.name}>
                    <div className="flex items-center justify-between mb-1.5">
                      <p className="text-sm font-medium text-brand-black">{g.name}</p>
                      <p className="text-sm font-bold text-brand-green">{p}%</p>
                    </div>
                    <div className="w-full bg-stone-100 rounded-full h-2">
                      <div className="h-2 rounded-full bg-brand-green" style={{ width: `${p}%` }} />
                    </div>
                    <p className="text-xs text-slate-400 mt-1">{fmt(g.current_amount_cents)} of {fmt(g.target_amount_cents)}</p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ── Recent transactions ── */}
      {(recentTxns ?? []).length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100">
            <p className="font-semibold text-brand-black">Recent transactions</p>
            <Link href="/app/transactions" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
              See all →
            </Link>
          </div>
          <div className="divide-y divide-stone-100">
            {(recentTxns ?? []).map((t) => {
              const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string; icon: string; color: string } | null | undefined;
              return (
                <div key={t.id} className="flex items-center gap-4 px-6 py-3.5">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                    style={{ backgroundColor: cat?.color ? `${cat.color}18` : "#f5f5f4" }}
                  >
                    {cat?.icon ?? "💳"}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-brand-black truncate">{t.merchant_name ?? t.name}</p>
                    <p className="text-xs text-slate-400">{cat?.name ?? "Uncategorized"} · {fmtDate(t.date)}</p>
                  </div>
                  <p className={`text-sm font-semibold shrink-0 ${t.amount_cents < 0 ? "text-brand-green" : "text-brand-black"}`}>
                    {t.amount_cents < 0 ? "+" : ""}{fmt(Math.abs(t.amount_cents))}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
