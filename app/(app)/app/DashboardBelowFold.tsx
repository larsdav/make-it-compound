import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import Card from "@/components/ui/Card";
import TextLink from "@/components/ui/TextLink";
import ProgressBar from "@/components/ui/ProgressBar";
import { computeEarmarked } from "@/lib/budget/earmarked";
import { resolveGoalCurrentCents } from "@/lib/goals";
import DashboardCharts from "./DashboardChartsLazy";
import { FindACoachNudge } from "@/components/app/FindACoachNudge";
import RealtimeMount from "@/components/portal/RealtimeMount";
import { computeWeeklyRoundup } from "@/lib/roundup";
import RoundupCard from "@/components/app/RoundupCard";
import WealthBuildingCard from "@/components/app/WealthBuildingCard";
import type { WealthBuildingTotals, WealthPretaxContribution } from "@/lib/wealth-building";
import BudgetAlertsCard from "@/components/app/BudgetAlertsCard";
import SpendingAnomaliesCard from "@/components/app/SpendingAnomaliesCard";
import CoachHubCard from "@/components/app/CoachHubCard";
import { listForClient as listClientActionItems } from "@/lib/coach/action-items";
import { listAssignmentsForClient } from "@/lib/coach/assignments";
import { listOpenForClient as listClientGoalProposals } from "@/lib/coach/goal-proposals";
import GettingStartedChecklist from "@/components/app/GettingStartedChecklist";
import ProactiveHint from "@/components/app/ProactiveHint";
import { HINT_KEYS } from "@/lib/hints";
import { fmtCents as fmt, fmtDateShort as fmtDate } from "@/lib/format";
import MerchantAvatar from "@/components/app/MerchantAvatar";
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
  merchant_name_normalized: string | null; merchant_logo_url: string | null;
  amount_cents: number; category_id: string | null;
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
  // Net-worth milestone — computed in the hero (page.tsx) from the same
  // snapshot data; threaded down to <DashboardCharts> so it renders adjacent
  // to the net-worth trend chart instead of up in the hero (three net-worth
  // "lenses" — headline figure, milestone, trend — read as one cluster).
  netWorthMilestone: { key: string; title: string; narrative: string } | null;
  netWorthMilestoneInitiallyDismissed: boolean;
  // Deferred queries — kicked off in the parent (concurrently with the hero
  // render) and awaited here, behind the Suspense boundary, so the hero can
  // flush first.
  recentTxnsP: Promise<{ results?: RecentRow[] }>;
  cashFlowAggP: Promise<{ results?: { month: string; income: number; expense: number }[] }>;
  prevAggRawP: Promise<{ results?: { category_id: string | null; month: string; spent: number }[] }>;
  /** Current-month online-vs-in-store spend breakdown (Plaid payment_channel,
   *  migration 0140). `payment_channel` is null for manual rows and
   *  transactions synced before this migration. */
  channelAggP: Promise<{ results?: { payment_channel: string | null; amount: number }[] }>;
  roundupWindowTxnsP: Promise<{ results?: { amount_cents: number; date: string }[] }>;
  wealthBuildingP: Promise<WealthBuildingTotals | null>;
  /** Declared 401(k)/match/HSA, already prorated onto the card's window. Null
   *  when the household declared none — the card then renders transfers only. */
  wealthPretaxP: Promise<WealthPretaxContribution | null>;
  coachConnectionRowP: Promise<{ id: string } | null>;
  coachNudgeDismissedP: Promise<string | null>;
  hasCategoryRuleRowP: Promise<{ x: number } | null>;
  getStartedRowP: Promise<{ getting_started_dismissed: number } | null>;
  dismissedHintsP: Promise<Set<string>>;
  /** Gates the compact "FIRE Plan" dashboard card (Compound Plus feature,
   *  /app/plan). Resolved concurrently with the hero so it never blocks it. */
  isPlusP: Promise<boolean>;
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
  upcomingRecurring, netWorthMilestone, netWorthMilestoneInitiallyDismissed,
  recentTxnsP, cashFlowAggP, prevAggRawP, channelAggP, roundupWindowTxnsP, wealthBuildingP, wealthPretaxP,
  coachConnectionRowP, coachNudgeDismissedP,
  hasCategoryRuleRowP, getStartedRowP, dismissedHintsP, isPlusP,
}: BelowFoldProps) {
  // Coach action items + goal proposals + homework — kicked off here; all
  // resolve to empty arrays when the client has no active coach connection.
  const coachActionItemsPromise   = listClientActionItems(userId).catch(() => []);
  const coachGoalProposalsPromise = listClientGoalProposals(userId).catch(() => []);
  const homeworkPromise           = listAssignmentsForClient(userId).catch(() => []);

  const [
    recentTxnsRaw, cashFlowAgg, prevAggRaw, channelAgg, roundupWindowTxns, wealthBuilding, wealthPretax,
    coachConnectionRow, coachNudgeDismissed,
    hasCategoryRuleRow, getStartedRow, dismissedHints,
    coachActionItems, coachGoalProposals, homework,
    isPlus,
  ] = await Promise.all([
    recentTxnsP, cashFlowAggP, prevAggRawP, channelAggP, roundupWindowTxnsP, wealthBuildingP, wealthPretaxP,
    coachConnectionRowP, coachNudgeDismissedP,
    hasCategoryRuleRowP, getStartedRowP, dismissedHintsP,
    coachActionItemsPromise, coachGoalProposalsPromise, homeworkPromise,
    isPlusP,
  ]);

  // Online vs. in-store spend breakdown (current month). 'in store' + 'online'
  // are Plaid's own payment_channel values; everything else (null, 'other')
  // rolls into "other" so a partial-coverage household (mix of pre-0140 rows
  // and fresh syncs) doesn't undercount silently.
  const channelTotals = (channelAgg.results ?? []).reduce(
    (acc, r) => {
      if (r.payment_channel === "online") acc.online += r.amount;
      else if (r.payment_channel === "in store") acc.inStore += r.amount;
      else acc.other += r.amount;
      return acc;
    },
    { online: 0, inStore: 0, other: 0 },
  );
  const channelKnownTotal = channelTotals.online + channelTotals.inStore;

  const hasConnectedCoach = !!coachConnectionRow;
  const coachNudgeInitiallyDismissed = coachNudgeDismissed === "1";

  // Coach name — only needed if any coach subsection has content to show
  // (also drives the shared "From {coachName}" section heading below).
  let coachActionItemsCoachName: string | null = null;
  if ((coachActionItems.length > 0 || coachGoalProposals.length > 0 || homework.length > 0) && coachConnectionRow) {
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
      return { categoryId: b.category_id, name: cat?.name ?? "Category", icon: cat?.icon ?? "📊", spent, limit: b.amount_cents, pct };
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
    { key: "bank",      label: "Connect a Bank Account",            done: accountsCount > 0,        href: "/app/accounts",      hint: "Pulls your last 90 days of transactions automatically." },
    { key: "budget",    label: "Set Up Your First Budget Category", done: budgetRows.length > 0,    href: "/app/budget",        hint: "Start with rent, groceries, and one fun category." },
    { key: "goal",      label: "Create a Savings Goal",             done: goals.length > 0,         href: "/app/goals",         hint: "Even a $500 emergency fund counts." },
    { key: "categorize",label: "Categorize a Transaction",          done: !!hasCategoryRuleRow,     href: "/app/transactions",  hint: "Compound learns from corrections and applies them next time." },
    { key: "subs",      label: "Review Your Subscriptions",         done: false,                    href: "/app/subscriptions", hint: "We flag price hikes and ones you may have forgotten." },
  ];
  const checklistDismissed = getStartedRow?.getting_started_dismissed === 1;

  // A user who has connected a bank, set at least one budget, and created a
  // goal is "established" — past the setup phase. We use this to keep the two
  // onboarding/upsell cards from nagging indefinitely: the getting-started
  // checklist only shows to users still setting up, and the find-a-coach
  // nudge only shows to established users (a coach upsell to someone who just
  // connected their first account is premature). They're mutually exclusive.
  const essentialsDone = accountsCount > 0 && budgetRows.length > 0 && goals.length > 0;

  const netWorthHistory = [...snapshots].reverse().map((s) => ({
    month: new Date(s.month + "T12:00:00").toLocaleDateString("en-US", { month: "short", year: "2-digit" }),
    netWorth: s.net_worth_cents,
    assets: s.assets_cents,
    debts: s.debts_cents,
  }));

  // ── "Needs attention" — capped at the top 2 by severity so the dashboard
  // stays calm. Previously these five banners (safe-to-spend warning, budget
  // alerts, spending spike, round-up) all rendered independently and could
  // stack four-high. Now we keep only the two highest-priority ones; each card
  // additionally self-hides client-side once dismissed, so fewer than 2 may
  // ultimately render. Priority: money-trouble warning first, opportunity last.
  const attentionSlots: ReactNode[] = [];
  if (totalIncome > 0 && safeToSpend < 0 && !dismissedHints.has(HINT_KEYS.safeToSpendNegative)) {
    attentionSlots.push(
      <ProactiveHint
        key="safe-negative"
        hintKey={HINT_KEYS.safeToSpendNegative}
        tone="warning"
        title="Safe to spend just went negative"
        learnMoreHref="/help/safe-to-spend"
      >
        You&apos;ve committed more this month than you&apos;ve earned — between spending, upcoming
        recurring bills, and savings goal contributions. Nothing&apos;s broken; this is a
        signal to trim a category, delay a discretionary purchase, or revisit a goal&apos;s
        monthly commitment. Your budget and goals show where the commitments live.
      </ProactiveHint>,
    );
  }
  if (overBudgetCategories.length > 0) {
    attentionSlots.push(
      <BudgetAlertsCard key="budget-alerts" alerts={overBudgetCategories} monthKey={monthStart} />,
    );
  }
  if (anomalies.length > 0) {
    attentionSlots.push(
      <SpendingAnomaliesCard key="anomalies" anomalies={anomalies} monthKey={monthStart} />,
    );
  }
  if (roundup.totalCents > 0 && roundupEligibleGoals.length > 0) {
    attentionSlots.push(
      <Fragment key="roundup">
        {!dismissedHints.has(HINT_KEYS.roundupAvailable) && (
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
        <RoundupCard
          weeklyRoundupCents={roundup.totalCents}
          txnCount={roundup.txnCount}
          windowStartIso={roundup.windowStart}
          goals={roundupEligibleGoals}
        />
      </Fragment>,
    );
  }
  const shownAttention = attentionSlots.slice(0, 2);

  // ── Section presence — a labeled section heading never renders over an
  // empty section (e.g. a household with no coach shows no "From your
  // coach" heading at all). Mirrors the "hasContent" decision each section's
  // components already make internally.
  const hasCoachContent = coachGoalProposals.length > 0 || coachActionItems.length > 0 || homework.length > 0;

  // The wealth card shows when EITHER source is non-zero — pre-tax alone is
  // enough, since a household saving purely through payroll deferral has no
  // transfers to observe. Computed here (not just `!!wealthBuilding`, which is
  // non-null even for an all-zero result) so the section heading and the card
  // agree about whether there is anything to show.
  const wealthTotals = wealthBuilding ?? { savingCents: 0, investingCents: 0, totalCents: 0 };
  const showWealthCard = wealthTotals.totalCents + (wealthPretax?.totalCents ?? 0) > 0;

  const hasThisMonthContent =
    shownAttention.length > 0 || showWealthCard || topCats.length > 0 || displayGoals.length > 0 || upcomingRecurring.length > 0;
  const netWorthMilestoneShowing = !!netWorthMilestone && !netWorthMilestoneInitiallyDismissed;
  const hasTrends =
    netWorthHistory.length > 1 || cashFlow.some((m) => m.income !== 0 || m.expense !== 0) || netWorthMilestoneShowing;

  return (
    <>
      {/* ── Getting-started checklist (setup phase only) — leads the
            below-fold area for users who haven't finished onboarding. ── */}
      {!essentialsDone && (
        <GettingStartedChecklist items={checklistItems} dismissed={checklistDismissed} />
      )}

      {/* ══ From your coach — one hub card (proposals + action items +
            homework) instead of three separate back-to-back cards ══ */}
      {hasCoachContent && (
        <section aria-labelledby="section-coach-heading">
          <h2 id="section-coach-heading" className="text-xs font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-3 px-1">
            {coachActionItemsCoachName ? `From ${coachActionItemsCoachName}` : "From your coach"}
          </h2>
          <CoachHubCard
            initialProposals={coachGoalProposals}
            initialItems={coachActionItems}
            initialAssignments={homework}
            coachName={coachActionItemsCoachName}
            headingId="section-coach-heading"
          />
        </section>
      )}

      {/* ── FIRE plan nudge (Compound Plus) — compact link card, no data of
            its own, so it never adds a query to the dashboard's hot path ── */}
      {isPlus && (
        <Link
          href="/app/plan"
          className="flex items-center justify-between gap-3 rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 px-5 py-3.5 hover:border-brand-green/40 dark:hover:border-mint/30 transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span aria-hidden="true" className="text-lg shrink-0">🔥</span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-brand-black dark:text-ink-50">FIRE Plan</p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 truncate">
                See your work-optional date and run what-if scenarios
              </p>
            </div>
          </div>
          <span aria-hidden="true" className="text-sm font-semibold text-brand-green dark:text-mint shrink-0">
            View →
          </span>
        </Link>
      )}

      {/* ══ This month — budget alerts/anomalies, wealth-building, top
            spend/goals, and upcoming recurring bills ══ */}
      {hasThisMonthContent && (
        <section aria-labelledby="section-this-month-heading">
          <h2 id="section-this-month-heading" className="text-xs font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-3 px-1">
            This month
          </h2>
          <div className="space-y-6">
            {/* ── Wealth-building rollup (saving + investing this month) ── */}
            {showWealthCard && (
              <WealthBuildingCard totals={wealthTotals} monthsBack={1} pretax={wealthPretax} />
            )}

            {/* ── Needs attention (top 2 by severity; see above) ── */}
            {shownAttention}

            {/* ── Top spending + Goals ── */}
            {(topCats.length > 0 || displayGoals.length > 0) && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {topCats.length > 0 ? (
                  <Card bordered className="px-6 py-5">
                    <div className="flex items-center justify-between mb-5">
                      <p className="font-semibold text-brand-black dark:text-ink-50">Top Spending · {monthLabel}</p>
                      <TextLink href="/app/transactions" className="text-xs">
                        All Transactions →
                      </TextLink>
                    </div>
                    <div className="space-y-3">
                      {topCats.map((cat) => {
                        const barPct = Math.round((cat.total / topCats[0]!.total) * 100);
                        return (
                          <div key={cat.name}>
                            <div className="flex items-center justify-between mb-1">
                              <div className="flex items-center gap-2">
                                <span className="text-base w-6 text-center">{cat.icon}</span>
                                <span className="text-sm text-gray-700 dark:text-ink-50/80">{cat.name}</span>
                              </div>
                              <span className="text-sm font-semibold text-brand-black dark:text-ink-50">{fmt(cat.total)}</span>
                            </div>
                            <ProgressBar value={barPct} height="sm" fillStyle={{ backgroundColor: cat.color }} aria-label={`${cat.name} spending`} />
                          </div>
                        );
                      })}
                    </div>
                    {totalBudgeted > 0 && daysElapsed < daysInMonth && (
                      <div className="mt-4 pt-3 border-t border-stone-100 dark:border-white/8 flex items-center justify-between text-xs">
                        <span className="text-gray-500 dark:text-ink-50/65">Projected month-end</span>
                        <span className={`font-semibold ${projectedMonthEnd > totalBudgeted ? "text-rose-600" : "text-gray-600 dark:text-ink-50/80"}`}>
                          {fmt(projectedMonthEnd)}
                          {projectedMonthEnd > totalBudgeted && <span className="text-rose-500 ml-1">(over budget)</span>}
                        </span>
                      </div>
                    )}
                    {/* Online vs. in-store split (Plaid payment_channel,
                        migration 0140) — only when there's enough coverage to
                        be meaningful. */}
                    {channelKnownTotal > 0 && (
                      <div className="mt-3 pt-3 border-t border-stone-100 dark:border-white/8 flex items-center justify-between text-xs">
                        <span className="text-gray-500 dark:text-ink-50/65">Online vs. in-store</span>
                        <span className="text-gray-600 dark:text-ink-50/80">
                          {fmt(channelTotals.online)} online · {fmt(channelTotals.inStore)} in-store
                        </span>
                      </div>
                    )}
                  </Card>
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
                  <Card bordered className="px-6 py-5">
                    <div className="flex items-center justify-between mb-5">
                      <p className="font-semibold text-brand-black dark:text-ink-50">Active Goals</p>
                      <TextLink href="/app/goals" className="text-xs">
                        View All →
                      </TextLink>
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
                              <p className="text-sm font-medium text-brand-black dark:text-ink-50">{g.name}</p>
                              <p className="text-sm font-bold text-brand-green">{p}%</p>
                            </div>
                            <ProgressBar value={p} aria-label={`${g.name} progress`} />
                            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">{fmt(currentCents)} of {fmt(g.target_amount_cents)}</p>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                ) : (
                  <StartAGoalCard topCats={topCats} totalSpent={totalSpent} />
                )}
              </div>
            )}

            {/* ── Upcoming recurring ── */}
            {upcomingRecurring.length > 0 && (
              <Card bordered className="overflow-hidden">
                <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-white/8">
                  <div>
                    <p className="font-semibold text-brand-black dark:text-ink-50">Due This Month</p>
                    <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">Recurring Bills Not Yet Seen in {monthLabel}</p>
                  </div>
                  <TextLink href="/app/transactions" className="text-xs">
                    Transactions →
                  </TextLink>
                </div>
                <div className="divide-y divide-stone-100 dark:divide-white/8">
                  {upcomingRecurring.map((item) => (
                    <div key={item.merchant} className="flex items-center gap-4 px-6 py-3.5">
                      <MerchantAvatar logoUrl={item.logoUrl ?? null} icon={item.icon} color={item.color} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{item.merchant}</p>
                        <p className="text-xs text-gray-500 dark:text-ink-50/65">Recurring · typically {fmt(item.typicalCents)}</p>
                      </div>
                      <span className="text-xs font-medium text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full shrink-0">Pending</span>
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </div>
        </section>
      )}

      {/* ══ Trends — net worth over time (+ its milestone banner) and cash
            flow ══ */}
      {hasTrends && (
        <section aria-labelledby="section-trends-heading">
          <h2 id="section-trends-heading" className="text-xs font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-3 px-1">
            Trends
          </h2>
          <DashboardCharts
            netWorthHistory={netWorthHistory}
            cashFlow={cashFlow}
            netWorthMilestone={netWorthMilestone}
            netWorthMilestoneInitiallyDismissed={netWorthMilestoneInitiallyDismissed}
          />
        </section>
      )}

      {/* ── Find a coach nudge (established users only) ── */}
      {essentialsDone && (
        <FindACoachNudge
          initialDismissed={coachNudgeInitiallyDismissed}
          hasConnectedCoach={hasConnectedCoach}
        />
      )}

      {/* ── Recent transactions (stays last) ── */}
      {recentTxns.length > 0 && (
        <Card bordered className="overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-white/8">
            <p className="font-semibold text-brand-black dark:text-ink-50">Recent Transactions</p>
            <TextLink href="/app/transactions" className="text-xs">
              See All →
            </TextLink>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-white/8">
            {recentTxns.map((t) => {
              const cat = t.categories;
              return (
                <div key={t.id} className="flex items-center gap-4 px-6 py-3.5">
                  <MerchantAvatar logoUrl={t.merchant_logo_url} icon={cat?.icon ?? "💳"} color={cat?.color ?? null} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{t.merchant_name_normalized || t.merchant_name || t.name}</p>
                    <p className="text-xs text-gray-500 dark:text-ink-50/65">{cat?.name ?? "Uncategorized"} · {fmtDate(t.date)}</p>
                  </div>
                  <p className={`text-sm font-semibold shrink-0 ${t.amount_cents < 0 ? "text-brand-green" : "text-brand-black dark:text-ink-50"}`}>
                    {t.amount_cents < 0 ? "+" : ""}{fmt(Math.abs(t.amount_cents))}
                  </p>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Auto-refresh when Plaid sync writes new data. */}
      <RealtimeMount tables={["transactions", "accounts", "plaid_items"]} />
    </>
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
        <p className="font-semibold text-white">Start a Savings Goal</p>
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

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4 text-center text-xs">
        <GoalChip emoji="🛟" label="Emergency Fund" amount="$1,000" />
        <GoalChip emoji="🚗" label="Car Repair"     amount="$2,000" />
        <GoalChip emoji="✈️" label="Family Trip"     amount="$3,500" />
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
    <Card bordered className="px-6 py-5">
      <p className="font-semibold text-brand-black dark:text-ink-50 mb-4">{monthLabel} at a glance</p>
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <p className="text-xs text-gray-500 dark:text-ink-50/65">Spent</p>
          <p className="text-lg font-bold text-brand-black dark:text-ink-50">{fmt(totalSpent)}</p>
        </div>
        <div>
          <p className="text-xs text-gray-500 dark:text-ink-50/65">Net So Far</p>
          <p className={`text-lg font-bold ${net >= 0 ? "text-brand-green" : "text-rose-600"}`}>{fmt(net)}</p>
        </div>
        <div>
          <p className="text-xs text-gray-500 dark:text-ink-50/65">Projected month-end</p>
          <p className="text-lg font-bold text-brand-black dark:text-ink-50">{fmt(projectedMonthEnd)}</p>
        </div>
        <div>
          <p className="text-xs text-gray-500 dark:text-ink-50/65">Days left</p>
          <p className="text-lg font-bold text-brand-black dark:text-ink-50">{daysLeft}</p>
        </div>
      </div>
    </Card>
  );
}
