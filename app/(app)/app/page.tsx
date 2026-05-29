import type { Metadata } from "next";
import Link from "next/link";
import { getRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile } from "@/lib/auth/request-profile";
import { getEnvAsync } from "@/lib/cf-context";
import { getRecurringForUser } from "@/lib/recurring";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { computeEarmarked, computeDiscretionary } from "@/lib/budget/earmarked";
import { upsertNetWorthSnapshot } from "@/app/(app)/actions";
import DashboardCharts from "./DashboardChartsLazy";
import FinancialHealthScore from "@/components/portal/FinancialHealthScore";
import { WinOfWeekBanner } from "@/components/app/WinOfWeekBanner";
import { mondayOfThisWeek } from "@/lib/wins/detector";
import { BudgetHealthScore } from "@/components/app/BudgetHealthScore";
import { SpendingInsightCard } from "@/components/app/SpendingInsightCard";
import { FinancialChatCard } from "@/components/app/FinancialChatCard";
import { FindACoachNudge } from "@/components/app/FindACoachNudge";
import RealtimeMount from "@/components/portal/RealtimeMount";
import { fmtDelta, fmtPct } from "@/lib/format";
import { computeWeeklyRoundup } from "@/lib/roundup";
import { getMonthBoundaries } from "@/lib/month-boundaries";
import RoundupCard from "@/components/app/RoundupCard";
import CoachActionItemsCard from "@/components/app/CoachActionItemsCard";
import CoachGoalProposalCard from "@/components/app/CoachGoalProposalCard";
import { listForClient as listClientActionItems } from "@/lib/coach/action-items";
import { listOpenForClient as listClientGoalProposals } from "@/lib/coach/goal-proposals";
import GettingStartedChecklist from "@/components/app/GettingStartedChecklist";
import HelpHint from "@/components/ui/HelpHint";
import ProactiveHint from "@/components/app/ProactiveHint";
import { getDismissedHints, HINT_KEYS } from "@/lib/hints";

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
  const user = await getRequestUser();
  const userId = user?.id ?? "";

  if (!userId) {
    return null;
  }

  const now = new Date();
  const env = await getEnvAsync();

  // Coach action items + goal proposals — kicked off in parallel with the
  // big Promise.all below. Both resolve to empty arrays when the client
  // has no active coach connection (and the cards auto-hide), so the
  // null-coach path costs two bounded D1 queries (each covered by
  // client_status_idx + client_status_idx, respectively).
  const coachActionItemsPromise   = listClientActionItems(userId).catch(() => []);
  const coachGoalProposalsPromise = listClientGoalProposals(userId).catch(() => []);

  // Timezone comes from the middleware-stamped profile header — no D1 read on
  // the hot path. Falls back to a direct read only when the header is missing
  // (e.g. an internal redirect that bypassed middleware).
  const cachedProfile = await getRequestProfile();
  const tzPromise: Promise<string | null> = cachedProfile
    ? Promise.resolve(cachedProfile.preferredTimezone)
    : env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(userId)
        .first<{ preferred_timezone: string | null }>()
        .then((r) => r?.preferred_timezone ?? null);

  // Household read scope — fetched in parallel with the rest.
  const [scope, transferIds, timezone] = await Promise.all([
    getHouseholdReadScope(userId, env),
    getTransferCategoryIds(userId, env),
    tzPromise,
  ]);

  const { monthStart, monthEnd, monthLabel } = getMonthBoundaries(timezone);

  // Last 6 months for cash flow
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1).toISOString().split("T")[0]!;
  // 3 months back for anomaly detection — defined here so it joins the main Promise.all
  const threeMonthsBackStart = new Date(now.getFullYear(), now.getMonth() - 3, 1).toISOString().split("T")[0]!;
  // 7-day window for the round-up "save what you would have rounded up" card.
  const sevenDaysAgoIso = new Date(now.getTime() - 7 * 86_400_000).toISOString().split("T")[0]!;
  // Win-of-the-week banner only shows Fri/Sat; everywhere else we skip
  // the D1 + KV read entirely so the dashboard stays cheap.
  const isWinDay = now.getUTCDay() === 5 || now.getUTCDay() === 6;
  const winWeekStart = isWinDay ? mondayOfThisWeek(now) : null;
  const xSc      = transferExclusionClause(transferIds);
  const acctSc   = householdScopeSql(scope, "user_id");
  const piSc     = householdScopeSql(scope, "user_id");
  const txnSc    = householdScopeSql(scope, "user_id");
  const budgetSc = householdScopeSql(scope, "user_id");
  const goalSc   = householdScopeSql(scope, "user_id");
  const nwSc     = householdScopeSql(scope, "user_id");
  const cashSc   = householdScopeSql(scope, "user_id");
  const recentSc = householdScopeSql(scope, "user_id");
  const prevSc   = householdScopeSql(scope, "user_id");

  type CatRow = { id: string; name: string; icon: string; color: string };

  // 12 parallel fetches: 9 D1/KV queries + categories KV + recurring KV +
  // anomaly D1. Previously categories, recurring, and the anomaly query ran
  // serially after this block (~300 ms of chained latency eliminated).
  const [
    accountsRes, currentMonthTxns, budgetsRaw, goalsRes,
    recentTxnsRaw, cashFlowAgg, snapshotsRes, coachConnectionRow, coachNudgeDismissed,
    cachedCategories, upcomingRecurring, prevAggRaw, roundupWindowTxns,
    winRow, winDismissedRaw,
    hasCategoryRuleRow, getStartedRow, dismissedHints,
  ] = await Promise.all([
    env.DB_CORE.prepare(
      // Hide accounts whose Plaid Item was disconnected — net-worth math
      // shouldn't include stale balances from removed banks.
      `SELECT type, current_balance_cents FROM accounts
       WHERE ${acctSc.whereClause}
         AND (plaid_item_id IS NULL
              OR plaid_item_id NOT IN (
                SELECT id FROM plaid_items WHERE ${piSc.whereClause} AND status = 'disconnected'
              ))`,
    ).bind(...acctSc.binds, ...piSc.binds).all<{ type: string; current_balance_cents: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT amount_cents, category_id FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
    ).bind(...txnSc.binds, monthStart, monthEnd, ...xSc.binds).all<{ amount_cents: number; category_id: string | null }>(),
    env.DB_CORE.prepare(
      `SELECT amount_cents, category_id FROM budgets WHERE ${budgetSc.whereClause} AND month = ?`,
    ).bind(...budgetSc.binds, monthStart).all<{ amount_cents: number; category_id: string }>(),
    env.DB_CORE.prepare(
      `SELECT g.id, g.name, g.type, g.emoji, g.target_amount_cents, g.current_amount_cents,
              g.target_date, g.account_id, g.starting_balance_cents,
              a.current_balance_cents AS account_balance_cents
       FROM goals g
       LEFT JOIN accounts a ON a.id = g.account_id
       WHERE ${goalSc.whereClause.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id")} AND g.status = 'active' AND g.archived_at IS NULL`,
    ).bind(...goalSc.binds).all<{ id: string; name: string; type: string; emoji: string | null; target_amount_cents: number; current_amount_cents: number; target_date: string | null; account_id: string | null; starting_balance_cents: number | null; account_balance_cents: number | null }>(),
    env.DB_LEDGER.prepare(
      `SELECT id, date, name, merchant_name, merchant_name_normalized, amount_cents, category_id
       FROM transactions WHERE ${recentSc.whereClause}
       ORDER BY date DESC, created_at DESC LIMIT 5`,
    ).bind(...recentSc.binds).all<{ id: string; date: string; name: string; merchant_name: string | null; merchant_name_normalized: string | null; amount_cents: number; category_id: string | null }>(),
    // Cash flow chart in 6 GROUP BY rows instead of 2000 raw txns.
    env.DB_LEDGER.prepare(
      `SELECT substr(date,1,7) AS month,
              COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income,
              COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END), 0) AS expense
       FROM transactions
       WHERE ${cashSc.whereClause} AND date >= ?${xSc.sql}
       GROUP BY substr(date,1,7)`,
    ).bind(...cashSc.binds, sixMonthsAgo, ...xSc.binds).all<{ month: string; income: number; expense: number }>(),
    env.DB_CORE.prepare(
      `SELECT month, net_worth_cents, assets_cents, debts_cents
       FROM net_worth_snapshots WHERE ${nwSc.whereClause}
       ORDER BY month DESC LIMIT 12`,
    ).bind(...nwSc.binds).all<{ month: string; net_worth_cents: number; assets_cents: number; debts_cents: number }>(),
    env.DB_CORE.prepare(
      // Coach connections stay strictly per-user — household members
      // don't inherit each other's coach. Each member can connect their
      // own coach independently.
      "SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1",
    ).bind(userId).first<{ id: string }>().catch(() => null),
    env.KV_CACHE.get(`coach_nudge_dismissed:${userId}`).catch(() => null),
    getCategoriesForScope(scope.userIds, env),
    // Recurring detection still per-user — it's a behavioural signal
    // about the caller's own spending pattern, not the household's.
    getRecurringForUser(userId, env, timezone),
    env.DB_LEDGER.prepare(
      `SELECT category_id,
              substr(date,1,7) AS month,
              SUM(amount_cents) AS spent
       FROM transactions
       WHERE ${prevSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id, substr(date,1,7)`,
    ).bind(...prevSc.binds, threeMonthsBackStart, monthStart, ...xSc.binds).all<{ category_id: string | null; month: string; spent: number }>(),
    // Last 7 days of spending — used to compute the round-up "what you'd
    // have saved this week" card. Cheap query: bounded by date + scope.
    env.DB_LEDGER.prepare(
      `SELECT amount_cents, date FROM transactions
       WHERE ${recentSc.whereClause} AND date >= ? AND amount_cents > 0`,
    ).bind(...recentSc.binds, sevenDaysAgoIso).all<{ amount_cents: number; date: string }>(),
    // Win-of-the-week banner data — server-rendered so the dashboard
    // never shifts when (or if) the banner appears. Returns null on
    // non-Fri/Sat without hitting D1.
    winWeekStart
      ? env.DB_CORE.prepare(
          `SELECT win_type, win_title, win_narrative, week_start
           FROM weekly_wins
           WHERE user_id IN (${recentSc.binds.map(() => "?").join(",")}) AND week_start = ?
           ORDER BY created_at DESC LIMIT 1`,
        ).bind(...recentSc.binds, winWeekStart).first<{ win_type: string; win_title: string; win_narrative: string; week_start: string }>().catch(() => null)
      : Promise.resolve(null),
    winWeekStart
      ? env.KV_CACHE.get(`win_dismissed:${userId}:${winWeekStart}`).catch(() => null)
      : Promise.resolve(null),
    // Has the household ever taught Compound a category rule? Drives the
    // checklist item "Categorize a transaction" — proves the user has
    // actually corrected at least one merchant, not just installed.
    env.DB_CORE.prepare(
      `SELECT 1 AS x FROM category_rules WHERE ${householdScopeSql(scope, "user_id").whereClause} LIMIT 1`,
    ).bind(...householdScopeSql(scope, "user_id").binds).first<{ x: number }>().catch(() => null),
    env.DB_CORE.prepare(
      "SELECT getting_started_dismissed FROM profiles WHERE id = ?",
    ).bind(userId).first<{ getting_started_dismissed: number }>().catch(() => null),
    getDismissedHints(userId, env).catch(() => new Set<string>()),
  ]);
  const hasConnectedCoach = !!coachConnectionRow;
  const coachNudgeInitiallyDismissed = coachNudgeDismissed === "1";

  // Action items + goal proposals resolved alongside the main fetch — see
  // kickoff above. Fetch coach name once if either has content to display.
  const [coachActionItems, coachGoalProposals] = await Promise.all([
    coachActionItemsPromise, coachGoalProposalsPromise,
  ]);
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

  const accounts = accountsRes.results ?? [];
  const goals = goalsRes.results ?? [];
  const snapshots = snapshotsRes.results ?? [];
  const recentRows = recentTxnsRaw.results ?? [];
  const currentMonthRows = currentMonthTxns.results ?? [];
  // Single-pass split of the current month's rows into spend (positive)
  // and income (negative). Avoids running two near-identical D1 queries.
  const spendRows  = currentMonthRows.filter((t) => t.amount_cents > 0);
  const incomeTxns = currentMonthRows.filter((t) => t.amount_cents < 0);
  const budgetRows = budgetsRaw.results ?? [];

  const catMap = new Map<string, CatRow>(
    cachedCategories.map((c) => [c.id, { id: c.id, name: c.name, icon: c.icon, color: c.color }]),
  );
  const attachCat = <T extends { category_id: string | null }>(r: T) => ({
    ...r,
    categories: r.category_id ? catMap.get(r.category_id) ?? null : null,
  });
  const spendTxns = spendRows.map(attachCat);
  const budgets = budgetRows.map(attachCat);
  const recentTxns = recentRows.map(attachCat);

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
    upsertNetWorthSnapshot(netWorth, totalAssets, totalDebt).catch(() => {});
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

  // Cash flow: SQL already returned per-month sums. Reshape to the
  // chart-friendly { month, income, expense } the chart component
  // expects, falling back to 0 for months with no data.
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    return {
      key:   `${yr}-${String(mo).padStart(2, "0")}`,
      label: d.toLocaleDateString("en-US", { month: "short" }),
    };
  });
  const cashFlowByMonth = new Map((cashFlowAgg.results ?? []).map((r) => [r.month, r]));
  const cashFlow = months.map((m) => {
    const row = cashFlowByMonth.get(m.key);
    return { month: m.label, income: row?.income ?? 0, expense: row?.expense ?? 0 };
  });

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
  const daysLeft    = Math.max(1, daysInMonth - daysElapsed + 1);
  const dailyAvg = daysElapsed > 0 ? totalSpent / daysElapsed : 0;
  const projectedMonthEnd = Math.round(dailyAvg * daysInMonth);

  // ── Safe-to-Spend ──
  // Cash you can still spend this month without breaking your plan:
  //   income MTD − spent MTD − upcoming recurring bills not yet paid.
  // Negative = you're already over; the UI surfaces this as a warning.
  const upcomingBillsTotal = (upcomingRecurring ?? []).reduce(
    (s, r) => s + (r.typicalCents ?? 0),
    0,
  );

  // ── Earmarked rollup ──
  // For each active goal: compute the implied monthly commitment from
  // projectGoal. Account-linked goals derive current progress from
  // balance delta (matches /app/goals — see migration 0024). Without
  // this rollup, "safe to spend" treats goal money as discretionary
  // and a $5k emergency-fund hit looks like spending the user can
  // simply absorb next month — they can't.
  const earmarkInputs = (goals ?? []).map((g) => {
    const currentCents = g.account_id && g.account_balance_cents !== null
      ? Math.max(0, g.account_balance_cents - (g.starting_balance_cents ?? 0))
      : g.current_amount_cents;
    return {
      id:                 g.id,
      name:               g.name,
      type:               g.type,
      targetAmountCents:  g.target_amount_cents,
      currentAmountCents: currentCents,
      targetDate:         g.target_date,
    };
  });
  const earmarked = computeEarmarked(earmarkInputs);

  const safeToSpend = totalIncome - totalSpent - upcomingBillsTotal - earmarked.totalMonthlyCents;
  const safePerDay  = Math.round(safeToSpend / daysLeft);

  // True "discretionary remaining" — for the budget vs commitments breakdown
  // surfaced in the dashboard's safe-to-spend card. Splits committed money
  // (categories + goals + overspend) from the dollars genuinely free to move.
  const discretionary = computeDiscretionary({
    incomeCents:    totalIncome,
    budgetedCents:  totalBudgeted,
    earmarkedCents: earmarked.totalMonthlyCents,
    spentCents:     totalSpent,
  });

  // ── Net-worth month-over-month delta ──
  // snapshots is ORDER BY month DESC. If the latest snapshot is the
  // current month, compare it to the one before; otherwise compare the
  // live netWorth to the most recent snapshot.
  const latestSnap = snapshots[0] ?? null;
  const prevSnap   = latestSnap?.month === monthStart ? (snapshots[1] ?? null) : latestSnap;
  const netWorthMoMDelta = prevSnap ? netWorth - prevSnap.net_worth_cents : null;
  const netWorthMoMPct   = prevSnap && prevSnap.net_worth_cents !== 0
    ? (netWorthMoMDelta! / Math.abs(prevSnap.net_worth_cents)) * 100
    : null;

  // Top 3 goals for dashboard display — show all active goal types
  // (including emergency_fund). The "View all →" link routes to /app/goals
  // for anything beyond the first three.
  const displayGoals = (goals ?? []).slice(0, 3);

  // Round-up "weekly win" — what the user would have saved if every
  // purchase this week had been rounded up to the next dollar. Card
  // only renders when there's something to apply AND the user has at
  // least one active, non-completed goal to apply it to.
  const roundup = computeWeeklyRoundup(roundupWindowTxns.results ?? []);
  const roundupEligibleGoals = (goals ?? [])
    .filter((g) => g.current_amount_cents < g.target_amount_cents)
    .map((g) => ({
      id:                   g.id,
      name:                 g.name,
      type:                 g.type,
      emoji:                g.emoji,
      current_amount_cents: g.current_amount_cents,
      target_amount_cents:  g.target_amount_cents,
    }));

  // Spending anomalies — prevAggRaw fetched in the main Promise.all above.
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
    const months = prevCatMonthly[cat.name];
    if (!months) continue;
    const vals = Object.values(months);
    if (vals.length < 2) continue;
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
    if (avg < 1000) continue;
    const pctOver = ((cat.total - avg) / avg) * 100;
    if (pctOver > 30) anomalies.push({ name: cat.name, icon: cat.icon, color: cat.color, current: cat.total, avg, pctOver });
  }
  anomalies.sort((a, b) => b.pctOver - a.pctOver);

  // ── Getting-started checklist ──
  // Five items, all derived from real data. Auto-hides when all done, or
  // when the user has hit "Hide" (profiles.getting_started_dismissed).
  // The "Categorize a transaction" item proves user engagement — they had
  // to actually correct a merchant for category_rules to gain a row.
  const checklistItems = [
    { key: "bank",      label: "Connect a bank account",            done: (accounts ?? []).length > 0,    href: "/app/accounts",      hint: "Pulls your last 90 days of transactions automatically." },
    { key: "budget",    label: "Set up your first budget category", done: (budgets ?? []).length > 0,     href: "/app/budget",        hint: "Start with rent, groceries, and one fun category." },
    { key: "goal",      label: "Create a savings goal",             done: (goals ?? []).length > 0,       href: "/app/goals",         hint: "Even a $500 emergency fund counts." },
    { key: "categorize",label: "Categorize a transaction",          done: !!hasCategoryRuleRow,           href: "/app/transactions",  hint: "Compound learns from corrections and applies them next time." },
    { key: "subs",      label: "Review your subscriptions",         done: false,                          href: "/app/subscriptions", hint: "We flag price hikes and ones you may have forgotten." },
  ];
  const checklistDismissed = getStartedRow?.getting_started_dismissed === 1;

  // Net worth history for chart — reverse so oldest is left, newest right.
  const netWorthHistory = [...(snapshots ?? [])].reverse().map(s => ({
    month: new Date(s.month + "T12:00:00").toLocaleDateString("en-US", { month: "short", year: "2-digit" }),
    netWorth: s.net_worth_cents,
    assets: s.assets_cents,
    debts: s.debts_cents,
  }));

  if (!hasData) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-20 text-center">
        <div className="w-16 h-16 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-5">
          <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 21h18M5 21V10m4 11V10m6 11V10m4 11V10M3 10l9-7 9 7" />
          </svg>
        </div>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white mb-2">Welcome to Compound</h1>
        <p className="text-slate-500 dark:text-slate-400 text-sm mb-8 max-w-md mx-auto leading-relaxed">
          Connect a bank account to start. Compound pulls your last 90 days of transactions
          automatically and builds your dashboard around what it finds — net worth, spending,
          budgets, and goals.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href="/app/accounts" className="inline-block bg-brand-green text-white font-semibold px-7 py-3 rounded-xl hover:bg-emerald-800 transition-colors text-sm">
            Connect a bank →
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">

      {/* ── Stat strip — the at-a-glance summary band. Server-rendered so the
          three anchor numbers (net worth, safe-to-spend, month spending) paint
          instantly with no layout shift, and sit above every engagement card
          so they're never pushed below the fold. ── */}
      <DashboardStatStrip
        netWorth={netWorth}
        netWorthMoMDelta={netWorthMoMDelta}
        netWorthMoMPct={netWorthMoMPct}
        totalAssets={totalAssets}
        totalDebt={totalDebt}
        safeToSpend={safeToSpend}
        safePerDay={safePerDay}
        daysLeft={daysLeft}
        totalIncome={totalIncome}
        totalSpent={totalSpent}
        totalBudgeted={totalBudgeted}
        budgetOver={budgetOver}
        monthLabel={monthLabel}
      />

      {/* ── Win of the Week (Fri/Sat only, auto-hides otherwise) ── */}
      <WinOfWeekBanner
        initialWin={winRow ? {
          winType:      winRow.win_type,
          winTitle:     winRow.win_title,
          winNarrative: winRow.win_narrative,
          weekStart:    winRow.week_start,
        } : null}
        initialDismissed={winDismissedRaw === "1"}
      />

      {/* ── Budget health score + this-week insight ──
          Two-column on lg+, stacked on mobile. items-stretch + h-full
          keep the cards the same height so the right card never dangles
          below the left. */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <BudgetHealthScore />
        <SpendingInsightCard />
      </div>

      {/* ── Ask Compound — AI Q&A over the user's own financial data ── */}
      <FinancialChatCard />

      {/* ── First-time round-up explainer. Fires the first time the
          round-up card has something to apply AND the user has at least
          one eligible goal. Sits just above the card so the user reads
          it before tapping Apply. */}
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

      {/* ── Coach proposals — render BEFORE action items because they're
          a one-tap decision point that may create new action context. */}
      <CoachGoalProposalCard
        initialProposals={coachGoalProposals}
        coachName={coachActionItemsCoachName}
      />

      {/* ── Coach action items — auto-hides when no items. Highest-priority
          card on the dashboard for clients with a coach because the items
          have explicit deadlines. */}
      <CoachActionItemsCard
        initialItems={coachActionItems}
        coachName={coachActionItemsCoachName}
      />

      {/* ── Round-up "weekly win" — auto-hides when there's nothing to
          apply or no eligible goals. Renders between budget/insight row
          and the net-worth hero so it sits at the eye-line of the page. */}
      <RoundupCard
        weeklyRoundupCents={roundup.totalCents}
        txnCount={roundup.txnCount}
        windowStartIso={roundup.windowStart}
        goals={roundupEligibleGoals}
      />

      {/* ── First-time safe-to-spend negative hint ──
          Fires only when the user actually hits the negative state for the
          first time. Dismissed permanently after "Got it". Skip when no
          income yet (no math to explain). */}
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
          monthly commitment. The breakdown on the right shows where the commitments live.
        </ProactiveHint>
      )}

      {/* ── Safe to Spend tile ──
          Total income MTD minus money already spent minus recurring bills
          not yet paid this month, then split per remaining day. The "per
          day" figure is the most actionable framing — copying Copilot. */}
      {totalIncome > 0 && (
        <div className={`rounded-2xl px-5 py-5 sm:px-6 sm:py-6 border ${
          safeToSpend > 0
            ? "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/40"
            : "bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/40"
        }`}>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <p className={`text-xs font-bold uppercase tracking-widest mb-1 ${
                safeToSpend > 0
                  ? "text-emerald-700 dark:text-emerald-400"
                  : "text-rose-700 dark:text-rose-400"
              }`}>
                {safeToSpend > 0 ? "Safe to spend" : "Over your plan"}
                <HelpHint label="What is safe to spend?" learnMoreHref="/help/safe-to-spend">
                  What&apos;s left for the rest of the month after your income, money already spent,
                  upcoming recurring bills, and savings goal commitments are accounted for.
                  The per-day figure paces it across the days remaining.
                </HelpHint>
              </p>
              <p className={`text-3xl sm:text-4xl font-bold tabular-nums ${
                safeToSpend > 0 ? "text-brand-black dark:text-white" : "text-rose-700 dark:text-rose-300"
              }`}>
                {fmt(Math.abs(safeToSpend))}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {safeToSpend > 0
                  ? <>≈ <span className="font-semibold tabular-nums">{fmt(Math.max(0, safePerDay))}</span>/day for the next {daysLeft} day{daysLeft === 1 ? "" : "s"}</>
                  : <>You&apos;ve already committed more than {monthLabel}&apos;s income.</>}
              </p>
            </div>
            <div className="text-right text-xs text-slate-500 dark:text-slate-400 space-y-0.5 tabular-nums">
              <p>Income <span className="font-semibold text-brand-black dark:text-white ml-2">{fmt(totalIncome)}</span></p>
              <p>− Spent <span className="font-semibold text-brand-black dark:text-white ml-2">{fmt(totalSpent)}</span></p>
              {upcomingBillsTotal > 0 && (
                <p>− Bills due <span className="font-semibold text-brand-black dark:text-white ml-2">{fmt(upcomingBillsTotal)}</span></p>
              )}
              {earmarked.totalMonthlyCents > 0 && (
                <p title={earmarked.perGoal.filter(g => g.monthlyCents > 0).map(g => `${g.name}: ${fmt(g.monthlyCents)}/mo`).join("\n")}>
                  − Goals <span className="font-semibold text-brand-black dark:text-white ml-2">{fmt(earmarked.totalMonthlyCents)}</span>
                </p>
              )}
              {discretionary.discretionaryCents > 0 && (
                <p className="pt-1 mt-1 border-t border-slate-200 dark:border-slate-700">
                  Discretionary <span className="font-semibold text-emerald-700 dark:text-emerald-400 ml-2">{fmt(discretionary.discretionaryCents)}</span>
                </p>
              )}
            </div>
          </div>
        </div>
      )}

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

      {/* ── Getting-started checklist (auto-hides when all done or dismissed) ── */}
      <GettingStartedChecklist items={checklistItems} dismissed={checklistDismissed} />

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

      {/* ── Top spending + Goals ──
          Two-column on lg+. If only one side has data the other side renders
          a contextual fallback (or the row collapses entirely) so the grid
          never leaves a yawning empty column next to a populated card. */}
      {(topCats.length > 0 || displayGoals.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {topCats.length > 0 ? (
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
          ) : (
            // Only goals — show a quick-glance "month at a glance" card opposite.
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
                    <p className="text-sm font-medium text-brand-black dark:text-white truncate">{t.merchant_name_normalized || t.merchant_name || t.name}</p>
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

      {/* Auto-refresh when Plaid sync writes new transactions, account
          balances change, or a plaid_item flips status. Debounced so a
          bulk webhook arrival only triggers one router.refresh(). */}
      <RealtimeMount tables={["transactions", "accounts", "plaid_items"]} />
    </div>
  );
}

/**
 * At-a-glance summary band at the very top of the dashboard. Three anchor
 * numbers in one compact row (stacked on mobile, 3-up on sm+):
 *   • Net Worth      — the headline figure, with its MoM delta + assets/debt.
 *   • Safe to Spend  — the most actionable number; muted when no income yet.
 *   • Month spending — spent vs budgeted, with over/left.
 * Server-rendered from numbers the page already computed, so it paints
 * instantly with no fetch or layout shift.
 */
function DashboardStatStrip({
  netWorth,
  netWorthMoMDelta,
  netWorthMoMPct,
  totalAssets,
  totalDebt,
  safeToSpend,
  safePerDay,
  daysLeft,
  totalIncome,
  totalSpent,
  totalBudgeted,
  budgetOver,
  monthLabel,
}: {
  netWorth: number;
  netWorthMoMDelta: number | null;
  netWorthMoMPct: number | null;
  totalAssets: number;
  totalDebt: number;
  safeToSpend: number;
  safePerDay: number;
  daysLeft: number;
  totalIncome: number;
  totalSpent: number;
  totalBudgeted: number;
  budgetOver: boolean;
  monthLabel: string;
}) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-stone-100 dark:divide-gray-800">
      {/* Net Worth — headline */}
      <div className="px-5 py-4 sm:py-5">
        <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400 dark:text-slate-500 mb-1">Net Worth</p>
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <p className="text-2xl sm:text-3xl font-bold text-brand-black dark:text-white tabular-nums break-words">{fmt(netWorth)}</p>
          {netWorthMoMDelta !== null && netWorthMoMDelta !== 0 && (
            <span
              className={`inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums ${
                netWorthMoMDelta > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
              }`}
              title="vs. last month"
            >
              {netWorthMoMDelta > 0 ? "▲" : "▼"} {fmtDelta(netWorthMoMDelta)}
              {netWorthMoMPct !== null && Number.isFinite(netWorthMoMPct) && (
                <span className="text-slate-400 dark:text-slate-500">({fmtPct(netWorthMoMPct)})</span>
              )}
            </span>
          )}
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-1 tabular-nums">
          Assets {fmt(totalAssets)} · Debt {fmt(totalDebt)}
        </p>
      </div>

      {/* Safe to Spend */}
      <div className="px-5 py-4 sm:py-5">
        {totalIncome > 0 ? (
          <>
            <p className={`text-[11px] font-bold uppercase tracking-widest mb-1 ${
              safeToSpend >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
            }`}>
              {safeToSpend >= 0 ? "Safe to Spend" : "Over Your Plan"}
            </p>
            <p className={`text-2xl sm:text-3xl font-bold tabular-nums ${
              safeToSpend >= 0 ? "text-brand-black dark:text-white" : "text-rose-700 dark:text-rose-300"
            }`}>
              {fmt(Math.abs(safeToSpend))}
            </p>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-1 tabular-nums">
              {safeToSpend >= 0
                ? <>≈ {fmt(Math.max(0, safePerDay))}/day · {daysLeft} day{daysLeft === 1 ? "" : "s"} left</>
                : <>Committed more than {monthLabel}&apos;s income</>}
            </p>
          </>
        ) : (
          <>
            <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400 dark:text-slate-500 mb-1">Safe to Spend</p>
            <p className="text-2xl sm:text-3xl font-bold text-slate-300 dark:text-slate-600 tabular-nums">—</p>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">No income detected this month yet</p>
          </>
        )}
      </div>

      {/* This month's spending */}
      <div className="px-5 py-4 sm:py-5">
        <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400 dark:text-slate-500 mb-1">{monthLabel} Spending</p>
        <p className="text-2xl sm:text-3xl font-bold text-brand-black dark:text-white tabular-nums">{fmt(totalSpent)}</p>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-1 tabular-nums">
          {totalBudgeted > 0
            ? <>of {fmt(totalBudgeted)} · <span className={budgetOver ? "text-rose-600 dark:text-rose-400 font-semibold" : "text-brand-green font-semibold"}>{budgetOver ? `${fmt(totalSpent - totalBudgeted)} over` : `${fmt(totalBudgeted - totalSpent)} left`}</span></>
            : "No budget set"}
        </p>
      </div>
    </div>
  );
}

/**
 * Right-slot fallback shown when the user has no active goals yet. Picks
 * the biggest spending category so the "redirect $X/mo into savings" prompt
 * is grounded in the user's actual numbers — not a generic CTA.
 */
function StartAGoalCard({
  topCats,
  totalSpent,
}: {
  topCats: { name: string; icon: string; color: string; total: number }[];
  totalSpent: number;
}) {
  const top = topCats[0];
  // Realistic monthly redirect: 10% of the biggest category, rounded to $5.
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
 * spending yet this month (e.g. brand-new account synced mid-month).
 * Surfaces the basic month dial so the row isn't asymmetric.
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
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-5">
      <p className="font-semibold text-brand-black dark:text-white mb-4">{monthLabel} at a glance</p>
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <p className="text-xs text-slate-400 dark:text-slate-500">Spent</p>
          <p className="text-lg font-bold text-brand-black dark:text-white">{fmt(totalSpent)}</p>
        </div>
        <div>
          <p className="text-xs text-slate-400 dark:text-slate-500">Net so far</p>
          <p className={`text-lg font-bold ${net >= 0 ? "text-brand-green" : "text-rose-600"}`}>{fmt(net)}</p>
        </div>
        <div>
          <p className="text-xs text-slate-400 dark:text-slate-500">Projected month-end</p>
          <p className="text-lg font-bold text-brand-black dark:text-white">{fmt(projectedMonthEnd)}</p>
        </div>
        <div>
          <p className="text-xs text-slate-400 dark:text-slate-500">Days left</p>
          <p className="text-lg font-bold text-brand-black dark:text-white">{daysLeft}</p>
        </div>
      </div>
    </div>
  );
}
