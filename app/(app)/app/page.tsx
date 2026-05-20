import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { upsertNetWorthSnapshot } from "@/app/(app)/actions";
import DashboardCharts from "./DashboardChartsLazy";
import FinancialHealthScore from "@/components/portal/FinancialHealthScore";
import { WinOfWeekBanner } from "@/components/app/WinOfWeekBanner";
import { BudgetHealthScore } from "@/components/app/BudgetHealthScore";
import { SpendingInsightCard } from "@/components/app/SpendingInsightCard";
import { FindACoachNudge } from "@/components/app/FindACoachNudge";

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
  const { data: { user } } = await supabase.auth.getUser();
  const userId = user?.id ?? "";
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd   = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0]!;
  const monthLabel = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  // Last 6 months for cash flow
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1).toISOString().split("T")[0]!;

  if (!userId) {
    return null;
  }
  const env = await getEnvAsync();

  type CatRow = { id: string; name: string; icon: string; color: string };

  const [
    accountsRes, spendTxnsRaw, incomeTxnsRaw, budgetsRaw, goalsRes,
    recentTxnsRaw, allTxnsRaw, snapshotsRes, coachConnectionRow, coachNudgeDismissed,
  ] = await Promise.all([
    env.DB_CORE.prepare("SELECT type, current_balance_cents FROM accounts WHERE user_id = ?")
      .bind(userId).all<{ type: string; current_balance_cents: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT amount_cents, category_id FROM transactions
       WHERE user_id = ? AND date >= ? AND date <= ? AND amount_cents > 0`,
    ).bind(userId, monthStart, monthEnd).all<{ amount_cents: number; category_id: string | null }>(),
    env.DB_LEDGER.prepare(
      `SELECT amount_cents FROM transactions
       WHERE user_id = ? AND date >= ? AND date <= ? AND amount_cents < 0`,
    ).bind(userId, monthStart, monthEnd).all<{ amount_cents: number }>(),
    env.DB_CORE.prepare(
      "SELECT amount_cents, category_id FROM budgets WHERE user_id = ? AND month = ?",
    ).bind(userId, monthStart).all<{ amount_cents: number; category_id: string }>(),
    env.DB_CORE.prepare(
      `SELECT name, type, target_amount_cents, current_amount_cents
       FROM goals WHERE user_id = ? AND status = 'active'`,
    ).bind(userId).all<{ name: string; type: string; target_amount_cents: number; current_amount_cents: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT id, date, name, merchant_name, amount_cents, category_id
       FROM transactions WHERE user_id = ?
       ORDER BY date DESC, created_at DESC LIMIT 5`,
    ).bind(userId).all<{ id: string; date: string; name: string; merchant_name: string | null; amount_cents: number; category_id: string | null }>(),
    env.DB_LEDGER.prepare(
      `SELECT date, amount_cents, merchant_name, name, category_id
       FROM transactions WHERE user_id = ? AND date >= ?
       ORDER BY date LIMIT 2000`,
    ).bind(userId, sixMonthsAgo).all<{ date: string; amount_cents: number; merchant_name: string | null; name: string; category_id: string | null }>(),
    env.DB_CORE.prepare(
      `SELECT month, net_worth_cents, assets_cents, debts_cents
       FROM net_worth_snapshots WHERE user_id = ? ORDER BY month LIMIT 13`,
    ).bind(userId).all<{ month: string; net_worth_cents: number; assets_cents: number; debts_cents: number }>(),
    env.DB_CORE.prepare(
      "SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1",
    ).bind(userId).first<{ id: string }>().catch(() => null),
    env.KV_CACHE.get(`coach_nudge_dismissed:${userId}`).catch(() => null),
  ]);
  const hasConnectedCoach = !!coachConnectionRow;
  const coachNudgeInitiallyDismissed = coachNudgeDismissed === "1";

  const accounts = accountsRes.results ?? [];
  const goals = goalsRes.results ?? [];
  const snapshots = snapshotsRes.results ?? [];
  const recentRows = recentTxnsRaw.results ?? [];
  const allRows = allTxnsRaw.results ?? [];
  const spendRows = spendTxnsRaw.results ?? [];
  const incomeTxns = incomeTxnsRaw.results ?? [];
  const budgetRows = budgetsRaw.results ?? [];

  // Hydrate categories in one cross-DB lookup.
  const allCatIds = new Set<string>();
  for (const r of [...recentRows, ...allRows, ...spendRows]) {
    if (r.category_id) allCatIds.add(r.category_id);
  }
  for (const b of budgetRows) if (b.category_id) allCatIds.add(b.category_id);
  const catMap = new Map<string, CatRow>();
  if (allCatIds.size > 0) {
    const ids = Array.from(allCatIds);
    const ph = ids.map(() => "?").join(",");
    const catRes = await env.DB_CORE
      .prepare(`SELECT id, name, icon, color FROM categories WHERE id IN (${ph})`)
      .bind(...ids)
      .all<CatRow>();
    for (const c of catRes.results ?? []) catMap.set(c.id, c);
  }
  // Attach hydrated category fields back onto each row so the rest of the
  // (long, already-written) page logic works unchanged.
  const attachCat = <T extends { category_id: string | null }>(r: T) => ({
    ...r,
    categories: r.category_id ? catMap.get(r.category_id) ?? null : null,
  });
  const spendTxns = spendRows.map(attachCat);
  const budgets = budgetRows.map(attachCat);
  const recentTxns = recentRows.map(attachCat);
  const allTxns = allRows.map(attachCat);

  const hasData = (accounts ?? []).length > 0;

  const totalAssets = (accounts ?? [])
    .filter(a => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt = (accounts ?? [])
    .filter(a => a.type === "credit" || a.type === "loan")
    .reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth = totalAssets - totalDebt;

  // Only upsert if no snapshot exists for this month yet
  const snapshotExistsThisMonth = (snapshots ?? []).some(s => s.month === monthStart);
  if (hasData && !snapshotExistsThisMonth) {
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
    const cat = t.categories;
    if (!cat) continue;
    if (!catSpend[t.category_id]) catSpend[t.category_id] = { ...cat, total: 0 };
    catSpend[t.category_id]!.total += t.amount_cents;
  }
  const topCats = Object.values(catSpend).sort((a, b) => b.total - a.total).slice(0, 5);

  // Per-category over-budget alerts (≥80% of limit)
  const overBudgetCategories = budgets
    .filter(b => b.amount_cents > 0 && b.category_id)
    .map(b => {
      const cat = b.categories;
      const spent = catSpend[b.category_id]?.total ?? 0;
      const pct = spent / b.amount_cents;
      return { name: cat?.name ?? "Category", icon: cat?.icon ?? "📊", spent, limit: b.amount_cents, pct };
    })
    .filter(c => c.pct >= 0.8)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 5);

  // Cash flow: last 6 months
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    return {
      label: d.toLocaleDateString("en-US", { month: "short" }),
      start: `${yr}-${String(mo).padStart(2, "0")}-01`,
      end:   new Date(yr, mo, 0).toISOString().split("T")[0]!,
    };
  });

  const cashFlow = months.map(m => {
    const txns = (allTxns ?? []).filter(t => t.date >= m.start && t.date <= m.end);
    const income  = txns.filter(t => t.amount_cents < 0).reduce((s, t) => s + Math.abs(t.amount_cents), 0);
    const expense = txns.filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0);
    return { month: m.label, income, expense };
  });

  // Recurring transactions: merchants appearing in 2+ of the last 3 prior months
  const priorMonths = Array.from({ length: 3 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (i + 1), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    return {
      start: `${yr}-${String(mo).padStart(2, "0")}-01`,
      end:   new Date(yr, mo, 0).toISOString().split("T")[0]!,
    };
  });

  const merchantMonthCount: Record<string, { months: Set<string>; totalCents: number; count: number; icon: string; color: string }> = {};
  for (const t of allTxns ?? []) {
    if (t.amount_cents <= 0) continue;
    const key = t.merchant_name || t.name;
    if (!key) continue;
    const inPrior = priorMonths.some(m => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const monthKey = t.date.slice(0, 7);
    if (!merchantMonthCount[key]) merchantMonthCount[key] = { months: new Set(), totalCents: 0, count: 0, icon: "", color: "" };
    merchantMonthCount[key].months.add(monthKey);
    merchantMonthCount[key].totalCents += t.amount_cents;
    merchantMonthCount[key].count++;
    const cat = t.categories;
    if (cat?.icon) merchantMonthCount[key].icon = cat.icon;
    if (cat?.color) merchantMonthCount[key].color = cat.color;
  }

  const seenThisMonth = new Set(
    (allTxns ?? [])
      .filter(t => t.date >= monthStart && t.date <= monthEnd && t.amount_cents > 0)
      .map(t => t.merchant_name || t.name)
      .filter(Boolean)
  );

  const upcomingRecurring = Object.entries(merchantMonthCount)
    .filter(([merchant, data]) => data.months.size >= 2 && !seenThisMonth.has(merchant))
    .map(([merchant, data]) => ({
      merchant,
      icon: data.icon || "🔄",
      color: data.color || "#94a3b8",
      typicalCents: Math.round(data.totalCents / data.count),
    }))
    .sort((a, b) => b.typicalCents - a.typicalCents)
    .slice(0, 8);

  // Financial health inputs
  const savingsRate = totalIncome > 0 ? Math.round(((totalIncome - totalSpent) / totalIncome) * 100) : null;
  const budgetAdherence = totalBudgeted > 0 ? Math.round((totalSpent / totalBudgeted) * 100) : null;
  const emergencyGoal = (goals ?? []).find(g => g.type === "emergency_fund");
  const emergencyFundMonths = emergencyGoal && totalSpent > 0
    ? Math.round((emergencyGoal.current_amount_cents / (totalSpent)) * 10) / 10
    : null;
  const sortedSnaps = (snapshots ?? []).slice().sort((a, b) => a.month.localeCompare(b.month));
  const netWorthTrend: "up" | "down" | "flat" | null =
    sortedSnaps.length >= 2
      ? sortedSnaps[sortedSnaps.length - 1]!.net_worth_cents > sortedSnaps[sortedSnaps.length - 2]!.net_worth_cents
        ? "up"
        : sortedSnaps[sortedSnaps.length - 1]!.net_worth_cents < sortedSnaps[sortedSnaps.length - 2]!.net_worth_cents
          ? "down"
          : "flat"
      : null;

  // Projected month-end spend
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysElapsed = now.getDate();
  const dailyAvg = daysElapsed > 0 ? totalSpent / daysElapsed : 0;
  const projectedMonthEnd = Math.round(dailyAvg * daysInMonth);

  // Top 3 goals for dashboard display
  const displayGoals = (goals ?? []).filter(g => g.type !== "emergency_fund").slice(0, 3);

  // Spending anomalies: compare current month vs 3-month avg
  const prevThreeMonths = Array.from({ length: 3 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (i + 1), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    return {
      start: `${yr}-${String(mo).padStart(2, "0")}-01`,
      end:   new Date(yr, mo, 0).toISOString().split("T")[0]!,
    };
  });
  const prevCatMonthly: Record<string, { __months?: Record<string, number> }> = {};
  for (const t of allTxns ?? []) {
    if (t.amount_cents <= 0) continue;
    const cat = t.categories;
    if (!cat?.name) continue;
    const inPrev = prevThreeMonths.some(m => t.date >= m.start && t.date <= m.end);
    if (!inPrev) continue;
    const moKey = t.date.slice(0, 7);
    if (!prevCatMonthly[cat.name]) prevCatMonthly[cat.name] = {};
    // we use a simple sum-per-period approach
    const catEntry = prevCatMonthly[cat.name]!;
    if (!catEntry.__months) catEntry.__months = {};
    catEntry.__months[moKey] = (catEntry.__months[moKey] ?? 0) + t.amount_cents;
  }
  const anomalies: { name: string; icon: string; color: string; current: number; avg: number; pctOver: number }[] = [];
  for (const cat of Object.values(catSpend)) {
    const months = prevCatMonthly[cat.name]?.__months as Record<string, number> | undefined;
    if (!months) continue;
    const vals = Object.values(months);
    if (vals.length < 2) continue;
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
    if (avg < 1000) continue; // ignore tiny categories
    const pctOver = ((cat.total - avg) / avg) * 100;
    if (pctOver > 30) anomalies.push({ name: cat.name, icon: cat.icon, color: cat.color, current: cat.total, avg, pctOver });
  }
  anomalies.sort((a, b) => b.pctOver - a.pctOver);

  // Onboarding checklist
  const hasAccounts = (accounts ?? []).length > 0;
  const hasTransactions = (recentTxns ?? []).length > 0;
  const hasBudget = (budgets ?? []).length > 0;
  const hasGoals = (goals ?? []).length > 0;
  const onboardingComplete = hasAccounts && hasTransactions && hasBudget && hasGoals;
  const onboardingSteps = [
    { label: "Add an account",        done: hasAccounts,    href: "/app/accounts" },
    { label: "Log a transaction",     done: hasTransactions, href: "/app/transactions" },
    { label: "Set up your budget",    done: hasBudget,      href: "/app/budget" },
    { label: "Create your first goal",done: hasGoals,       href: "/app/goals" },
  ];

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
        <h1 className="text-2xl font-bold text-brand-black dark:text-white mb-2">Welcome to your portal</h1>
        <p className="text-slate-500 dark:text-slate-400 text-sm mb-8 max-w-md mx-auto">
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
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">

      {/* ── Win of the Week (Fri/Sat only, auto-hides otherwise) ── */}
      <WinOfWeekBanner />

      {/* ── Budget health score + this-week insight ── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2">
          <BudgetHealthScore />
        </div>
        <SpendingInsightCard />
      </div>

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

      {/* ── Budget alerts ── */}
      {overBudgetCategories.length > 0 && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl px-5 py-4">
          <div className="flex items-center gap-2 mb-3">
            <svg className="w-4 h-4 text-amber-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">Budget alert</p>
          </div>
          <div className="space-y-2">
            {overBudgetCategories.map(c => (
              <div key={c.name} className="flex items-center justify-between gap-4">
                <span className="text-sm text-amber-800 dark:text-amber-300">
                  {c.icon} {c.name}
                </span>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                  c.pct >= 1
                    ? "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400"
                    : "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400"
                }`}>
                  {c.pct >= 1 ? "Over" : `${Math.round(c.pct * 100)}%`} · {fmt(c.spent)} / {fmt(c.limit)}
                </span>
              </div>
            ))}
          </div>
          <Link href="/app/budget" className="inline-block mt-3 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline">
            View budget →
          </Link>
        </div>
      )}

      {/* ── Onboarding checklist (dismisses when all done) ── */}
      {!onboardingComplete && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-5">
          <p className="font-semibold text-brand-black dark:text-white mb-1">Get started</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 mb-4">Complete these steps to unlock your full financial picture.</p>
          <div className="space-y-2.5">
            {onboardingSteps.map(step => (
              <div key={step.label} className="flex items-center gap-3">
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border-2 ${
                  step.done ? "bg-brand-green border-brand-green" : "border-stone-300 dark:border-gray-600"
                }`}>
                  {step.done && (
                    <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </div>
                {step.done ? (
                  <span className="text-sm text-slate-400 dark:text-slate-500 line-through">{step.label}</span>
                ) : (
                  <Link href={step.href} className="text-sm text-brand-black dark:text-white hover:text-brand-green transition-colors font-medium">
                    {step.label} →
                  </Link>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Spending anomalies ── */}
      {anomalies.length > 0 && (
        <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-2xl px-6 py-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-lg">⚠️</span>
            <p className="font-semibold text-amber-800 dark:text-amber-400">Spending spike detected</p>
          </div>
          <div className="space-y-2">
            {anomalies.slice(0, 3).map(a => (
              <div key={a.name} className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-sm">{a.icon}</span>
                  <span className="text-sm text-amber-900 dark:text-amber-300 font-medium truncate">{a.name}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-xs">
                  <span className="text-amber-700 dark:text-amber-400">{fmt(a.current)} this mo</span>
                  <span className="text-amber-500 dark:text-amber-600">vs {fmt(Math.round(a.avg))} avg</span>
                  <span className="font-bold text-rose-600">+{Math.round(a.pctOver)}%</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Charts row: net worth history + cash flow ── */}
      <DashboardCharts netWorthHistory={netWorthHistory} cashFlow={cashFlow} />

      {/* ── Month budget bar ── */}
      {totalBudgeted > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <p className="font-semibold text-brand-black dark:text-white text-sm">{monthLabel} spending</p>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">
                {fmt(totalSpent)} spent of {fmt(totalBudgeted)} budgeted
              </p>
            </div>
            <div className="text-right">
              <p className={`text-lg font-bold ${budgetOver ? "text-rose-600" : "text-brand-green"}`}>
                {budgetOver ? `${fmt(totalSpent - totalBudgeted)} over` : `${fmt(totalBudgeted - totalSpent)} left`}
              </p>
            </div>
          </div>
          <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-2.5">
            <div
              className={`h-2.5 rounded-full transition-all ${budgetOver ? "bg-rose-500" : "bg-brand-green"}`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          <div className="flex justify-between text-xs text-slate-400 dark:text-slate-500 mt-1.5">
            <span>0%</span>
            <Link href="/app/budget" className="text-brand-green font-medium hover:text-brand-gold transition-colors">
              View budget →
            </Link>
            <span>100%</span>
          </div>
          {daysElapsed < daysInMonth && (
            <div className="mt-3 pt-3 border-t border-stone-100 dark:border-gray-800 flex items-center justify-between text-xs">
              <span className="text-slate-400 dark:text-slate-500">Projected month-end</span>
              <span className={`font-semibold ${projectedMonthEnd > totalBudgeted ? "text-rose-600" : "text-slate-600 dark:text-slate-300"}`}>
                {fmt(projectedMonthEnd)}
                {projectedMonthEnd > totalBudgeted && <span className="text-rose-500 ml-1">(over budget)</span>}
              </span>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* ── Top categories ── */}
        {topCats.length > 0 && (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-5">
            <div className="flex items-center justify-between mb-5">
              <p className="font-semibold text-brand-black dark:text-white">Top spending · {monthLabel}</p>
              <Link href="/app/transactions" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
                All transactions →
              </Link>
            </div>
            <div className="space-y-3">
              {topCats.map((cat) => {
                const barPct = Math.round((cat.total / topCats[0]!.total) * 100);
                return (
                  <div key={cat.name}>
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <span className="text-base w-6 text-center">{cat.icon}</span>
                        <span className="text-sm text-slate-700 dark:text-slate-300">{cat.name}</span>
                      </div>
                      <span className="text-sm font-semibold text-brand-black dark:text-white">{fmt(cat.total)}</span>
                    </div>
                    <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-1.5">
                      <div className="h-1.5 rounded-full" style={{ width: `${barPct}%`, backgroundColor: cat.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Goals ── */}
        {displayGoals.length > 0 && (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-5">
            <div className="flex items-center justify-between mb-5">
              <p className="font-semibold text-brand-black dark:text-white">Active goals</p>
              <Link href="/app/goals" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
                View all →
              </Link>
            </div>
            <div className="space-y-5">
              {displayGoals.map((g) => {
                const p = Math.min(Math.round((g.current_amount_cents / g.target_amount_cents) * 100), 100);
                return (
                  <div key={g.name}>
                    <div className="flex items-center justify-between mb-1.5">
                      <p className="text-sm font-medium text-brand-black dark:text-white">{g.name}</p>
                      <p className="text-sm font-bold text-brand-green">{p}%</p>
                    </div>
                    <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-2">
                      <div className="h-2 rounded-full bg-brand-green" style={{ width: `${p}%` }} />
                    </div>
                    <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">{fmt(g.current_amount_cents)} of {fmt(g.target_amount_cents)}</p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ── Financial health score ── */}
      <FinancialHealthScore
        savingsRate={savingsRate}
        budgetAdherence={budgetAdherence}
        emergencyFundMonths={emergencyFundMonths}
        debtToIncomeRatio={null}
        netWorthTrend={netWorthTrend}
      />

      {/* ── Upcoming recurring ── */}
      {upcomingRecurring.length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-gray-800">
            <div>
              <p className="font-semibold text-brand-black dark:text-white">Due this month</p>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Recurring bills not yet seen in {monthLabel}</p>
            </div>
            <Link href="/app/transactions" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
              Transactions →
            </Link>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-gray-800">
            {upcomingRecurring.map((item) => (
              <div key={item.merchant} className="flex items-center gap-4 px-6 py-3.5">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                  style={{ backgroundColor: `${item.color}18` }}
                >
                  {item.icon}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-brand-black dark:text-white truncate">{item.merchant}</p>
                  <p className="text-xs text-slate-400 dark:text-slate-500">Recurring · typically {fmt(item.typicalCents)}</p>
                </div>
                <span className="text-xs font-medium text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full shrink-0">Pending</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Find a coach nudge (only if no coach yet, dismissable) ── */}
      <FindACoachNudge
        initialDismissed={coachNudgeInitiallyDismissed}
        hasConnectedCoach={hasConnectedCoach}
      />

      {/* ── Recent transactions ── */}
      {(recentTxns ?? []).length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-gray-800">
            <p className="font-semibold text-brand-black dark:text-white">Recent transactions</p>
            <Link href="/app/transactions" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
              See all →
            </Link>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-gray-800">
            {(recentTxns ?? []).map((t) => {
              const cat = t.categories;
              return (
                <div key={t.id} className="flex items-center gap-4 px-6 py-3.5">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                    style={{ backgroundColor: cat?.color ? `${cat.color}18` : "#f5f5f4" }}
                  >
                    {cat?.icon ?? "💳"}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-brand-black dark:text-white truncate">{t.merchant_name ?? t.name}</p>
                    <p className="text-xs text-slate-400 dark:text-slate-500">{cat?.name ?? "Uncategorized"} · {fmtDate(t.date)}</p>
                  </div>
                  <p className={`text-sm font-semibold shrink-0 ${t.amount_cents < 0 ? "text-brand-green" : "text-brand-black dark:text-white"}`}>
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
