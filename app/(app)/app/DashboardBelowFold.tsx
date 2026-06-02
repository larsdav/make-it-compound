import Link from "next/link";
import { computeEarmarked } from "@/lib/budget/earmarked";
import { resolveGoalCurrentCents } from "@/lib/goals";
import DashboardCharts from "./DashboardChartsLazy";
import FinancialHealthScore from "@/components/portal/FinancialHealthScore";
import { FindACoachNudge } from "@/components/app/FindACoachNudge";
import RealtimeMount from "@/components/portal/RealtimeMount";
import { computeWeeklyRoundup } from "@/lib/roundup";
import { blendedSavingsRate } from "@/lib/savings-rate";
import RoundupCard from "@/components/app/RoundupCard";
import WealthBuildingCard from "@/components/app/WealthBuildingCard";
import type { WealthBuildingTotals } from "@/lib/wealth-building";
import BudgetAlertsCard from "@/components/app/BudgetAlertsCard";
import SpendingAnomaliesCard from "@/components/app/SpendingAnomaliesCard";
import CoachActionItemsCard from "@/components/app/CoachActionItemsCard";
import CoachGoalProposalCard from "@/components/app/CoachGoalProposalCard";
import { listForClient as listClientActionItems } from "@/lib/coach/action-items";
import { listOpenForClient as listClientGoalProposals } from "@/lib/coach/goal-proposals";
import GettingStartedChecklist from "@/components/app/GettingStartedChecklist";
import ProactiveHint from "@/components/app/ProactiveHint";
import { HINT_KEYS } from "@/lib/hints";
import { fmtCents as fmt, fmtDateShort as fmtDate } from "@/lib/format";
import type { RecurringMerchant } from "@/lib/recurring";
import type { CompoundEnv } from "@/lib/db/env";

export type CatRow = { id: string; name: string; icon: string; color: string; is_income: boolean };
type CategoryLike = { id: string; name: string; icon: string; color: string; is_income: boolean };
type CurrentRow = { amount_cents: number; category_id: string | null };
type BudgetRow = { amount_cents: number; category_id: string };
type GoalRow = {
  id: string; name: string; type: string; emoji: string | null;
  target_amount_cents: number; current_amount_cents: number;
  target_date: string | null; account_id: string | null;
  starting_balance_cents: number | null; account_balance_cents: number | null;
};
type SnapRow = { month: string; net_worth_cents: number; assets_cents: number; debts_cents: number };
type RecentRow = {
  id: string; date: string; name: string; merchant_name: string | null;
  merchant_name_normalized: string | null; amount_cents: number; category_id: string | null;
};

interface BelowFoldProps {
  userId: string;
  env: CompoundEnv;
  monthStart: string;
  monthLabel: string;
  // Shared data already resolved for the hero — passed down so the body
  // doesn't re-query it.
  categories: CategoryLike[];
  currentMonthRows: CurrentRow[];
  budgetRows: BudgetRow[];
  goals: GoalRow[];
  snapshots: SnapRow[];
  accountsCount: number;
  upcomingRecurring: RecurringMerchant[];
  // Deferred queries — kicked off in the parent (concurrently with the hero
  // render) and awaited here, behind the Suspense boundary, so the hero can
  // flush first.
  recentTxnsP: Promise<{ results?: RecentRow[] }>;
  cashFlowAggP: Promise<{ results?: { month: string; income: number; expense: number }[] }>;
  prevAggRawP: Promise<{ results?: { category_id: string | null; month: string; spent: number }[] }>;
  roundupWindowTxnsP: Promise<{ results?: { amount_cents: number; date: string }[] }>;
  wealthBuildingP: Promise<WealthBuildingTotals | null>;
  coachConnectionRowP: Promise<{ id: string } | null>;
  coachNudgeDismissedP: Promise<string | null>;
  hasCategoryRuleRowP: Promise<{ x: number } | null>;
  getStartedRowP: Promise<{ getting_started_dismissed: number } | null>;
  dismissedHintsP: Promise<Set<string>>;
}

/**
 * Everything below the dashboard's hero (stat strip + win banner + the two
 * seeded AI cards). Rendered inside a <Suspense> boundary in the page so the
 * hero streams to the browser as soon as its fast data resolves, while these
 * heavier sections — the 6-month cash-flow aggregate, the 3-month anomaly
 * scan, coach queries, and the recent-transactions list — stream in behind a
 * skeleton. All SQL lives in the parent; this component only awaits the
 * already-issued promises and shapes the results for render.
 */
export default async function DashboardBelowFold({
  userId, env, monthStart, monthLabel,
  categories, currentMonthRows, budgetRows, goals, snapshots, accountsCount,
  upcomingRecurring,
  recentTxnsP, cashFlowAggP, prevAggRawP, roundupWindowTxnsP, wealthBuildingP,
  coachConnectionRowP, coachNudgeDismissedP,
  hasCategoryRuleRowP, getStartedRowP, dismissedHintsP,
}: BelowFoldProps) {
  // Coach action items + goal proposals — kicked off here; both resolve to
  // empty arrays when the client has no active coach connection.
  const coachActionItemsPromise   = listClientActionItems(userId).catch(() => []);
  const coachGoalProposalsPromise = listClientGoalProposals(userId).catch(() => []);

  const [
    recentTxnsRaw, cashFlowAgg, prevAggRaw, roundupWindowTxns, wealthBuilding,
    coachConnectionRow, coachNudgeDismissed,
    hasCategoryRuleRow, getStartedRow, dismissedHints,
    coachActionItems, coachGoalProposals,
  ] = await Promise.all([
    recentTxnsP, cashFlowAggP, prevAggRawP, roundupWindowTxnsP, wealthBuildingP,
    coachConnectionRowP, coachNudgeDismissedP,
    hasCategoryRuleRowP, getStartedRowP, dismissedHintsP,
    coachActionItemsPromise, coachGoalProposalsPromise,
  ]);

  const hasConnectedCoach = !!coachConnectionRow;
  const coachNudgeInitiallyDismissed = coachNudgeDismissed === "1";

  // Coach name — only needed if either card has content to show.
  let coachActionItemsCoachName: string | null = null;
  if ((coachActionItems.length > 0 || coachGoalProposals.length > 0) && coachConnectionRow) {
    const coachRow = await env.DB_CORE
      .prepare(
        `SELECT p.full_name FROM coach_connections cc
         JOIN profiles p ON p.id = cc.coach_id
         WHERE cc.customer_id = ? AND cc.status = 'active' LIMIT 1`,
      )
      .bind(userId)
      .first<{ full_name: string | null }>()
      .catch(() => null);
    coachActionItemsCoachName = coachRow?.full_name ?? null;
  }

  const now = new Date();

  const catMap = new Map<string, CatRow>(
    categories.map((c) => [c.id, { id: c.id, name: c.name, icon: c.icon, color: c.color, is_income: c.is_income }]),
  );
  const attachCat = <T extends { category_id: string | null }>(r: T) => ({
    ...r,
    categories: r.category_id ? catMap.get(r.category_id) ?? null : null,
  });

  const spendRows  = currentMonthRows.filter((t) => t.amount_cents > 0);
  const incomeTxns = currentMonthRows.filter((t) => t.amount_cents < 0);
  const spendTxns  = spendRows.map(attachCat);
  const budgets    = budgetRows.map(attachCat);
  const recentTxns = (recentTxnsRaw.results ?? []).map(attachCat);

  const totalSpent    = spendTxns.reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome   = incomeTxns.reduce((s, t) => s + Math.abs(t.amount_cents), 0);
  const totalBudgeted = budgets
    .filter((b) => !b.categories?.is_income)
    .reduce((s, b) => s + b.amount_cents, 0);
  const budgetPct  = totalBudgeted > 0 ? Math.min((totalSpent / totalBudgeted) * 100, 100) : 0;
  const budgetOver = totalSpent > totalBudgeted;

  // Top spending categories
  const catSpend: Record<string, { name: string; icon: string; color: string; total: number }> = {};
  for (const t of spendTxns) {
    if (!t.category_id) continue;
    const cat = t.categories;
    if (!cat) continue;
    if (!catSpend[t.category_id]) catSpend[t.category_id] = { ...cat, total: 0 };
    catSpend[t.category_id]!.total += t.amount_cents;
  }
  const topCats = Object.values(catSpend).sort((a, b) => b.total - a.total).slice(0, 5);

  // Per-category over-budget alerts (≥80% of limit)
  const overBudgetCategories = budgets
    .filter((b) => b.amount_cents > 0 && b.category_id && !b.categories?.is_income)
    .map((b) => {
      const cat = b.categories;
      const spent = catSpend[b.category_id]?.total ?? 0;
      const pct = spent / b.amount_cents;
      return { name: cat?.name ?? "Category", icon: cat?.icon ?? "📊", spent, limit: b.amount_cents, pct };
    })
    .filter((c) => c.pct >= 0.8)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 5);

  // Cash flow: SQL already returned per-month sums.
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    return { key: `${yr}-${String(mo).padStart(2, "0")}`, label: d.toLocaleDateString("en-US", { month: "short" }) };
  });
  const cashFlowByMonth = new Map((cashFlowAgg.results ?? []).map((r) => [r.month, r]));
  const cashFlow = months.map((m) => {
    const row = cashFlowByMonth.get(m.key);
    return { month: m.label, income: row?.income ?? 0, expense: row?.expense ?? 0 };
  });

  // Financial health inputs.
  // Savings rate uses the blended trailing window (same shared helper as the
  // analytics card) rather than the current month alone, so a one-off expense
  // — a home repair, an annual premium — doesn't tank the health score for a
  // month. `cashFlow` already excludes transfer categories at the query site.
  const { rate: savingsRate } = blendedSavingsRate(cashFlow);
  const budgetAdherence = totalBudgeted > 0 ? Math.round((totalSpent / totalBudgeted) * 100) : null;
  const emergencyGoal = goals.find((g) => g.type === "emergency_fund");
  const emergencyGoalCurrentCents = emergencyGoal
    ? resolveGoalCurrentCents({
        accountId:            emergencyGoal.account_id,
        startingBalanceCents: emergencyGoal.starting_balance_cents,
        accountBalanceCents:  emergencyGoal.account_balance_cents,
        currentAmountCents:   emergencyGoal.current_amount_cents,
      })
    : 0;
  // Use the average of the last 1–5 complete calendar months as the monthly
  // expense baseline. The current month is in-progress (only a partial slice
  // of the month has elapsed), so dividing by it inflates the months-covered
  // ratio early in the month and deflates it at month-end. Excluding the
  // current month and averaging completed months gives a stable denominator
  // regardless of when in the month the dashboard is loaded.
  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const completedMonthExpenses = months
    .filter((m) => m.key !== currentMonthKey)
    .map((m) => cashFlowByMonth.get(m.key)?.expense ?? 0)
    .filter((e) => e > 0);
  const avgMonthlyExpenseCents =
    completedMonthExpenses.length > 0
      ? completedMonthExpenses.reduce((s, e) => s + e, 0) / completedMonthExpenses.length
      : totalBudgeted > 0
        ? totalBudgeted
        : totalSpent;
  const emergencyFundMonths = emergencyGoal && avgMonthlyExpenseCents > 0
    ? Math.round((emergencyGoalCurrentCents / avgMonthlyExpenseCents) * 10) / 10
    : null;
  const sortedSnaps = snapshots.slice().sort((a, b) => a.month.localeCompare(b.month));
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

  // Safe-to-spend (only used here for the "went negative" hint).
  const upcomingBillsTotal = upcomingRecurring.reduce((s, r) => s + (r.typicalCents ?? 0), 0);
  const earmarkInputs = goals.map((g) => {
    const currentCents = g.account_id && g.account_balance_cents !== null
      ? Math.max(0, g.account_balance_cents - (g.starting_balance_cents ?? 0))
      : g.current_amount_cents;
    return {
      id: g.id, name: g.name, type: g.type,
      targetAmountCents: g.target_amount_cents, currentAmountCents: currentCents,
      targetDate: g.target_date,
    };
  });
  const earmarked = computeEarmarked(earmarkInputs);
  const safeToSpend = totalIncome - totalSpent - upcomingBillsTotal - earmarked.totalMonthlyCents;

  const displayGoals = goals.slice(0, 3);

  // Round-up "weekly win"
  const roundup = computeWeeklyRoundup(roundupWindowTxns.results ?? []);
  const roundupEligibleGoals = goals
    .map((g) => ({
      id: g.id, name: g.name, type: g.type, emoji: g.emoji,
      // Account-linked goals: use the live account-derived balance so an
      // already-funded goal isn't offered as roundup-eligible.
      current_amount_cents: resolveGoalCurrentCents({
        accountId:            g.account_id,
        startingBalanceCents: g.starting_balance_cents,
        accountBalanceCents:  g.account_balance_cents,
        currentAmountCents:   g.current_amount_cents,
      }),
      target_amount_cents: g.target_amount_cents,
    }))
    .filter((g) => g.current_amount_cents < g.target_amount_cents);

  // Spending anomalies
  const prevCatMonthly: Record<string, Record<string, number>> = {};
  for (const r of prevAggRaw.results ?? []) {
    if (!r.category_id) continue;
    const cat = catMap.get(r.category_id);
    if (!cat) continue;
    if (!prevCatMonthly[cat.name]) prevCatMonthly[cat.name] = {};
    prevCatMonthly[cat.name]![r.month] = r.spent;
  }
  const anomalies: { name: string; icon: string; color: string; current: number; avg: number; pctOver: number }[] = [];
  for (const cat of Object.values(catSpend)) {
    const ms = prevCatMonthly[cat.name];
    if (!ms) continue;
    const vals = Object.values(ms);
    if (vals.length < 2) continue;
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
    if (avg < 1000) continue;
    const pctOver = ((cat.total - avg) / avg) * 100;
    if (pctOver > 30) anomalies.push({ name: cat.name, icon: cat.icon, color: cat.color, current: cat.total, avg, pctOver });
  }
  anomalies.sort((a, b) => b.pctOver - a.pctOver);

  // Getting-started checklist
  const checklistItems = [
    { key: "bank",      label: "Connect a bank account",            done: accountsCount > 0,        href: "/app/accounts",      hint: "Pulls your last 90 days of transactions automatically." },
    { key: "budget",    label: "Set up your first budget category", done: budgetRows.length > 0,    href: "/app/budget",        hint: "Start with rent, groceries, and one fun category." },
    { key: "goal",      label: "Create a savings goal",             done: goals.length > 0,         href: "/app/goals",         hint: "Even a $500 emergency fund counts." },
    { key: "categorize",label: "Categorize a transaction",          done: !!hasCategoryRuleRow,     href: "/app/transactions",  hint: "Compound learns from corrections and applies them next time." },
    { key: "subs",      label: "Review your subscriptions",         done: false,                    href: "/app/subscriptions", hint: "We flag price hikes and ones you may have forgotten." },
  ];
  const checklistDismissed = getStartedRow?.getting_started_dismissed === 1;

  const netWorthHistory = [...snapshots].reverse().map((s) => ({
    month: new Date(s.month + "T12:00:00").toLocaleDateString("en-US", { month: "short", year: "2-digit" }),
    netWorth: s.net_worth_cents,
    assets: s.assets_cents,
    debts: s.debts_cents,
  }));

  return (
    <>
      {/* ── First-time round-up explainer ── */}
      {roundup.totalCents > 0 && roundupEligibleGoals.length > 0 && !dismissedHints.has(HINT_KEYS.roundupAvailable) && (
        <ProactiveHint
          hintKey={HINT_KEYS.roundupAvailable}
          tone="info"
          title="Your first weekly round-up is ready"
          learnMoreHref="/help/round-ups"
        >
          The card below shows the cents you would have saved this week if every purchase
          had been rounded up to the next dollar. Tap <strong>Apply</strong> to log it as a
          contribution to one of your goals — no real money moves, it&apos;s a mental
          commitment you&apos;ll match on your next paycheck.
        </ProactiveHint>
      )}

      {/* ── Coach proposals (before action items) ── */}
      <CoachGoalProposalCard
        initialProposals={coachGoalProposals}
        coachName={coachActionItemsCoachName}
      />

      {/* ── Coach action items ── */}
      <CoachActionItemsCard
        initialItems={coachActionItems}
        coachName={coachActionItemsCoachName}
      />

      {/* ── Wealth-building rollup (saving + investing this month) ── */}
      {wealthBuilding && <WealthBuildingCard totals={wealthBuilding} monthsBack={1} />}

      {/* ── Round-up "weekly win" ── */}
      <RoundupCard
        weeklyRoundupCents={roundup.totalCents}
        txnCount={roundup.txnCount}
        windowStartIso={roundup.windowStart}
        goals={roundupEligibleGoals}
      />

      {/* ── First-time safe-to-spend negative hint ── */}
      {totalIncome > 0 && safeToSpend < 0 && !dismissedHints.has(HINT_KEYS.safeToSpendNegative) && (
        <ProactiveHint
          hintKey={HINT_KEYS.safeToSpendNegative}
          tone="warning"
          title="Safe to spend just went negative"
          learnMoreHref="/help/safe-to-spend"
        >
          You&apos;ve committed more this month than you&apos;ve earned — between spending, upcoming
          recurring bills, and savings goal contributions. Nothing&apos;s broken; this is a
          signal to trim a category, delay a discretionary purchase, or revisit a goal&apos;s
          monthly commitment. Your budget and goals show where the commitments live.
        </ProactiveHint>
      )}

      {/* ── Savings rate hero ── */}
      {savingsRate !== null && (
        <SavingsRateCard savingsRatePct={Math.round(savingsRate * 100)} />
      )}

      {/* ── Budget alerts ── */}
      <BudgetAlertsCard alerts={overBudgetCategories} monthKey={monthStart} />

      {/* ── Getting-started checklist ── */}
      <GettingStartedChecklist items={checklistItems} dismissed={checklistDismissed} />

      {/* ── Spending anomalies ── */}
      <SpendingAnomaliesCard anomalies={anomalies} monthKey={monthStart} />

      {/* ── Charts row: net worth history + cash flow ── */}
      <DashboardCharts netWorthHistory={netWorthHistory} cashFlow={cashFlow} />

      {/* ── Month budget bar ── */}
      {totalBudgeted > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <p className="font-semibold text-brand-black dark:text-white text-sm">{monthLabel} spending</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {fmt(totalSpent)} spent of {fmt(totalBudgeted)} budgeted
              </p>
            </div>
            <div className="text-right">
              <p className={`text-lg font-bold ${budgetOver ? "text-rose-600" : "text-brand-green"}`}>
                {budgetOver ? `${fmt(totalSpent - totalBudgeted)} over` : `${fmt(totalBudgeted - totalSpent)} left`}
              </p>
            </div>
          </div>
          <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-2.5">
            <div
              className={`h-2.5 rounded-full transition-all ${budgetOver ? "bg-rose-500" : "bg-brand-green"}`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400 mt-1.5">
            <span>0%</span>
            <Link href="/app/budget" className="text-brand-green font-medium hover:text-brand-gold transition-colors">
              View budget →
            </Link>
            <span>100%</span>
          </div>
          {daysElapsed < daysInMonth && (
            <div className="mt-3 pt-3 border-t border-stone-100 dark:border-gray-800 flex items-center justify-between text-xs">
              <span className="text-slate-500 dark:text-slate-400">Projected month-end</span>
              <span className={`font-semibold ${projectedMonthEnd > totalBudgeted ? "text-rose-600" : "text-slate-600 dark:text-slate-300"}`}>
                {fmt(projectedMonthEnd)}
                {projectedMonthEnd > totalBudgeted && <span className="text-rose-500 ml-1">(over budget)</span>}
              </span>
            </div>
          )}
        </div>
      )}

      {/* ── Top spending + Goals ── */}
      {(topCats.length > 0 || displayGoals.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {topCats.length > 0 ? (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-5">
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
                      <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-1.5">
                        <div className="h-1.5 rounded-full" style={{ width: `${barPct}%`, backgroundColor: cat.color }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <MonthAtGlanceCard
              monthLabel={monthLabel}
              totalSpent={totalSpent}
              totalIncome={totalIncome}
              daysElapsed={daysElapsed}
              daysInMonth={daysInMonth}
              projectedMonthEnd={projectedMonthEnd}
            />
          )}

          {displayGoals.length > 0 ? (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-5">
              <div className="flex items-center justify-between mb-5">
                <p className="font-semibold text-brand-black dark:text-white">Active goals</p>
                <Link href="/app/goals" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
                  View all →
                </Link>
              </div>
              <div className="space-y-5">
                {displayGoals.map((g) => {
                  // Use the account-derived live balance for account-linked
                  // goals (matches /app/goals) — current_amount_cents is only
                  // the fallback for manually-tracked goals.
                  const currentCents = resolveGoalCurrentCents({
                    accountId:            g.account_id,
                    startingBalanceCents: g.starting_balance_cents,
                    accountBalanceCents:  g.account_balance_cents,
                    currentAmountCents:   g.current_amount_cents,
                  });
                  const p = Math.min(Math.round((currentCents / g.target_amount_cents) * 100), 100);
                  return (
                    <div key={g.name}>
                      <div className="flex items-center justify-between mb-1.5">
                        <p className="text-sm font-medium text-brand-black dark:text-white">{g.name}</p>
                        <p className="text-sm font-bold text-brand-green">{p}%</p>
                      </div>
                      <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-2">
                        <div className="h-2 rounded-full bg-brand-green" style={{ width: `${p}%` }} />
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{fmt(currentCents)} of {fmt(g.target_amount_cents)}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <StartAGoalCard topCats={topCats} totalSpent={totalSpent} />
          )}
        </div>
      )}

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
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-gray-800">
            <div>
              <p className="font-semibold text-brand-black dark:text-white">Due this month</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Recurring bills not yet seen in {monthLabel}</p>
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
                  <p className="text-xs text-slate-500 dark:text-slate-400">Recurring · typically {fmt(item.typicalCents)}</p>
                </div>
                <span className="text-xs font-medium text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full shrink-0">Pending</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Find a coach nudge ── */}
      <FindACoachNudge
        initialDismissed={coachNudgeInitiallyDismissed}
        hasConnectedCoach={hasConnectedCoach}
      />

      {/* ── Recent transactions ── */}
      {recentTxns.length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-gray-800">
            <p className="font-semibold text-brand-black dark:text-white">Recent transactions</p>
            <Link href="/app/transactions" className="text-xs text-brand-green font-medium hover:text-brand-gold transition-colors">
              See all →
            </Link>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-gray-800">
            {recentTxns.map((t) => {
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
                    <p className="text-sm font-medium text-brand-black dark:text-white truncate">{t.merchant_name_normalized || t.merchant_name || t.name}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{cat?.name ?? "Uncategorized"} · {fmtDate(t.date)}</p>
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

      {/* Auto-refresh when Plaid sync writes new data. */}
      <RealtimeMount tables={["transactions", "accounts", "plaid_items"]} />
    </>
  );
}

function SavingsRateCard({ savingsRatePct }: { savingsRatePct: number }) {
  const clamp = Math.max(-100, Math.min(100, savingsRatePct));
  const barPct = Math.max(0, clamp);
  const tier =
    clamp >= 50 ? { label: "Exceptional", color: "text-emerald-600 dark:text-emerald-400", bar: "bg-emerald-500" }
    : clamp >= 30 ? { label: "Strong", color: "text-brand-green", bar: "bg-brand-green" }
    : clamp >= 20 ? { label: "Solid", color: "text-brand-green", bar: "bg-brand-green" }
    : clamp >= 10 ? { label: "Building", color: "text-amber-600 dark:text-amber-400", bar: "bg-amber-400" }
    : clamp >= 0  ? { label: "Low", color: "text-amber-600 dark:text-amber-400", bar: "bg-amber-300" }
    : { label: "Negative", color: "text-rose-600 dark:text-rose-400", bar: "bg-rose-400" };

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-5">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 mb-1">Savings Rate · 6-month avg</p>
          <div className="flex items-baseline gap-2">
            <p className="text-3xl font-bold text-brand-black dark:text-white tabular-nums">{clamp}%</p>
            <span className={`text-sm font-semibold ${tier.color}`}>{tier.label}</span>
          </div>
        </div>
        <div className="text-right text-xs text-slate-500 dark:text-slate-400 space-y-0.5 shrink-0">
          <p><span className="font-semibold text-brand-green">20%+</span> Solid</p>
          <p><span className="font-semibold text-amber-500">10–20%</span> Building</p>
          <p className="hidden sm:block">FI in 10 yrs needs ~70%</p>
        </div>
      </div>
      <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-2">
        <div className={`h-2 rounded-full transition-all ${tier.bar}`} style={{ width: `${barPct}%` }} />
      </div>
      <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">
        Income minus spending as a share of income. Excludes transfers and internal moves.
      </p>
    </div>
  );
}

/**
 * Right-slot fallback shown when the user has no active goals yet.
 */
function StartAGoalCard({
  topCats,
  totalSpent,
}: {
  topCats: { name: string; icon: string; color: string; total: number }[];
  totalSpent: number;
}) {
  const top = topCats[0];
  const suggestedMonthly = top ? Math.max(25, Math.round((top.total * 0.10) / 500) * 5) : 50;
  const oneYear = suggestedMonthly * 12;

  return (
    <div className="bg-gradient-to-br from-brand-green to-emerald-800 dark:from-emerald-900 dark:to-emerald-950 rounded-2xl px-6 py-5 text-white flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <p className="font-semibold text-white">Start a savings goal</p>
        <Link href="/app/goals" className="text-xs text-brand-gold font-semibold hover:text-amber-300 transition-colors">
          Set one up →
        </Link>
      </div>

      {top && totalSpent > 0 ? (
        <p className="text-sm text-white/80 leading-relaxed mb-4">
          Your top spending category is <span className="font-semibold text-white">{top.icon} {top.name}</span>.
          Trimming it by ~10% and routing the difference to a sinking fund would build{" "}
          <span className="font-semibold text-brand-gold">{fmt(oneYear)}</span> in a year.
        </p>
      ) : (
        <p className="text-sm text-white/80 leading-relaxed mb-4">
          Pick a target — emergency fund, vacation, car repair, whatever&apos;s next — and Compound
          will track every dollar that moves toward it.
        </p>
      )}

      <div className="grid grid-cols-3 gap-2 mb-4 text-center text-xs">
        <GoalChip emoji="🛟" label="Emergency fund" amount="$1,000" />
        <GoalChip emoji="🚗" label="Car repair"     amount="$2,000" />
        <GoalChip emoji="✈️" label="Family trip"     amount="$3,500" />
      </div>

      <p className="text-[11px] text-white/50 mt-auto">
        Sinking funds beat surprise bills every time.
      </p>
    </div>
  );
}

function GoalChip({ emoji, label, amount }: { emoji: string; label: string; amount: string }) {
  return (
    <div className="bg-white/10 hover:bg-white/15 rounded-xl px-2 py-2.5 transition-colors">
      <p className="text-base leading-none mb-1">{emoji}</p>
      <p className="text-[10px] text-white/70 leading-tight">{label}</p>
      <p className="text-xs font-semibold text-brand-gold mt-0.5">{amount}</p>
    </div>
  );
}

/**
 * Left-slot fallback for the rare case where the user has goals but no
 * spending yet this month.
 */
function MonthAtGlanceCard({
  monthLabel,
  totalSpent,
  totalIncome,
  daysElapsed,
  daysInMonth,
  projectedMonthEnd,
}: {
  monthLabel: string;
  totalSpent: number;
  totalIncome: number;
  daysElapsed: number;
  daysInMonth: number;
  projectedMonthEnd: number;
}) {
  const daysLeft = Math.max(0, daysInMonth - daysElapsed);
  const net = totalIncome - totalSpent;
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-5">
      <p className="font-semibold text-brand-black dark:text-white mb-4">{monthLabel} at a glance</p>
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">Spent</p>
          <p className="text-lg font-bold text-brand-black dark:text-white">{fmt(totalSpent)}</p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">Net so far</p>
          <p className={`text-lg font-bold ${net >= 0 ? "text-brand-green" : "text-rose-600"}`}>{fmt(net)}</p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">Projected month-end</p>
          <p className="text-lg font-bold text-brand-black dark:text-white">{fmt(projectedMonthEnd)}</p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">Days left</p>
          <p className="text-lg font-bold text-brand-black dark:text-white">{daysLeft}</p>
        </div>
      </div>
    </div>
  );
}
