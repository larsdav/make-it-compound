import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import Heading from "@/components/ui/Heading";
import Card from "@/components/ui/Card";
import { getRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile } from "@/lib/auth/request-profile";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { withD1Retry } from "@/lib/db/session-db";
import { getRecurringForUser } from "@/lib/recurring";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { getWealthBuildingTotals, proratePretaxForWindow } from "@/lib/wealth-building";
import { loadHouseholdPretax } from "@/lib/savings/pretax";
import { isPlusTier } from "@/lib/billing/tier";
import { getDashboardCashflowAgg, getDashboardPrevAgg, getDashboardChannelAgg } from "@/lib/dashboard-agg-cache";
import { computeEarmarked } from "@/lib/budget/earmarked";
import { upsertNetWorthSnapshot } from "@/app/(app)/actions";
import { computeNetWorthFromAccounts } from "@/schemas/domain/account";
import { WinOfWeekBanner } from "@/components/app/WinOfWeekBanner";
import { OutstandingInvoiceBanner } from "@/components/app/OutstandingInvoiceBanner";
import { dbListClientInvoices } from "@/lib/mutations/coach-payments";
import { detectNetWorthMilestone } from "@/lib/milestones/net-worth";
import { mondayOfThisWeek } from "@/lib/wins/detector";
import { BudgetHealthScore } from "@/components/app/BudgetHealthScore";
import { SpendingInsightCard } from "@/components/app/SpendingInsightCard";
import { fmtDelta, fmtPct, fmtCents as fmt } from "@/lib/format";
import { getMonthBoundaries } from "@/lib/month-boundaries";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import { gapReviewHintKey, getDismissedHints } from "@/lib/hints";
import { parseGapReview } from "@/lib/budget-methods/method-change";
import { setupGuardRedirect } from "@/lib/budget-methods/migration";
import { getBudgetView } from "@/lib/budget-methods/household";
import { BUDGET_METHOD_INFO, METHOD_ONBOARDING_PATH, IMPLEMENTED_METHODS, BUDGET_METHODS } from "@/lib/budget-methods/types";
import {
  parseCustomMethodData,
  parseEnvelopeMethodData,
  parseFiftyThirtyTwentyMethodData,
  parseMethodData,
  parsePayYourselfFirstMethodData,
  parseZeroBasedMethodData,
  type BudgetSetupRow,
} from "@/lib/budget-methods/setup";
import { applyProfileTakeHome, resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";
import { resolveSavingsBasisContext } from "@/lib/budget-methods/savings-basis";
import { methodBudget } from "@/lib/budget-methods/headline-budget";
import { computeMonthPace, type MonthPace } from "@/lib/budget/month-pace";
import { MonthPaceMeter } from "@/components/app/MonthPaceMeter";
import { SafeToSpendBreakdown, type SafeToSpendParts } from "@/components/app/SafeToSpendBreakdown";
import PlanAheadBucketBand from "@/components/budget/plan-ahead/PlanAheadBucketBand";
import { trackEvent } from "@/lib/analytics/events";
import ProactiveHint from "@/components/app/ProactiveHint";
import { getCachedInsight } from "@/lib/ai/insight-cache";
import { getSeededHealthScore } from "@/lib/health-score-seed";
import { captureException } from "@/lib/observability";
import HouseholdInviteError from "@/components/errors/HouseholdInviteError";
import ZeroBasedDashboard from "@/components/dashboard/zero-based/ZeroBasedDashboard";
import FiftyThirtyTwentyDashboard from "@/components/dashboard/fifty-thirty-twenty/FiftyThirtyTwentyDashboard";
import CustomDashboard from "@/components/dashboard/custom/CustomDashboard";
import PayYourselfFirstDashboard from "@/components/dashboard/pay-yourself-first/PayYourselfFirstDashboard";
import EnvelopeDashboard from "@/components/dashboard/envelope/EnvelopeDashboard";
import DashboardBelowFold from "./DashboardBelowFold";

export const metadata: Metadata = {
  title: "Dashboard",
  robots: { index: false, follow: false },
};

type CatRow = { id: string; name: string; icon: string; color: string; is_income: boolean };

export default async function AppDashboard({
  searchParams,
}: {
  searchParams?: Promise<{ household_invite_error?: string }>;
}) {
  const user = await getRequestUser();
  const userId = user?.id ?? "";
  // Set by the post-login redirect when a household-invite redemption failed
  // mid-callback (Gap 7) — renders the explanation banner once, below.
  const inviteError = (await searchParams)?.household_invite_error ?? null;

  if (!userId) {
    return null;
  }

  const now = new Date();
  const env = await getEnvAsync();

  // Timezone comes from the middleware-stamped profile header — no D1 read on
  // the hot path. Falls back to a direct read only when the header is missing.
  const cachedProfile = await getRequestProfile();
  // The un-caught DB_CORE queries on this page (this fallback, accounts,
  // budgets, goals, snapshots) get withD1Retry so a transient D1 backend blip
  // retries instead of failing the hero render (the 2026-07-22
  // /app/transactions incident, applied here pre-emptively). Ledger queries
  // are covered already — ledgerForUser() returns a retryingBinding.
  const tzPromise: Promise<string | null> = cachedProfile
    ? Promise.resolve(cachedProfile.preferredTimezone)
    : withD1Retry(() => env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(userId)
        .first<{ preferred_timezone: string | null }>())
        .then((r) => r?.preferred_timezone ?? null);

  const [scope, timezone, budgetView] = await Promise.all([
    getHouseholdReadScope(userId, env),
    tzPromise,
    getBudgetView(env, userId),
  ]);
  const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);

  const { monthStart, monthEnd, monthLabel } = getMonthBoundaries(timezone);

  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1).toISOString().split("T")[0]!;
  const threeMonthsBackStart = new Date(now.getFullYear(), now.getMonth() - 3, 1).toISOString().split("T")[0]!;
  const sevenDaysAgoIso = new Date(now.getTime() - 7 * 86_400_000).toISOString().split("T")[0]!;
  const isWinDay = now.getUTCDay() === 5 || now.getUTCDay() === 6;
  const winWeekStart = isWinDay ? mondayOfThisWeek(now) : null;

  const xSc      = transferExclusionClause(transferIds);
  const acctSc   = householdScopeSql(scope, "user_id");
  const piSc     = householdScopeSql(scope, "user_id");
  const txnSc    = householdScopeSql(scope, "user_id");
  const budgetSc = householdScopeSql(scope, "user_id");
  const goalSc   = householdScopeSql(scope, "user_id");
  const nwSc     = householdScopeSql(scope, "user_id");
  const recentSc = householdScopeSql(scope, "user_id");

  // ── Issue every query up front (preserving the original SQL) ──
  // The hero (stat strip + win banner + the two seeded AI cards) awaits only
  // the fast subset below and renders immediately; the heavier/longer-tail
  // queries are handed to <DashboardBelowFold> as promises and awaited there,
  // behind a Suspense boundary, so the hero streams first. Profiling showed
  // this worker is CPU-bound (wall≈cpu) — flushing the hero early gives the
  // browser real numbers + lets it start fetching client chunks while the
  // server finishes rendering the rest.
  const accountsResP = withD1Retry(() => env.DB_CORE.prepare(
    `SELECT type, subtype, current_balance_cents FROM accounts
     WHERE ${acctSc.whereClause}
       AND (plaid_item_id IS NULL
            OR plaid_item_id NOT IN (
              SELECT id FROM plaid_items WHERE ${piSc.whereClause} AND status = 'disconnected'
            ))`,
  ).bind(...acctSc.binds, ...piSc.binds).all<{ type: string; subtype: string; current_balance_cents: number }>());

  const currentMonthTxnsP = ledgerForUser(userId, env).prepare(
    `SELECT amount_cents, category_id, excluded_from_rate FROM transactions
     WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
  ).bind(...txnSc.binds, monthStart, monthEnd, ...xSc.binds).all<{ amount_cents: number; category_id: string | null; excluded_from_rate: number }>();

  const budgetsRawP = withD1Retry(() => env.DB_CORE.prepare(
    `SELECT amount_cents, category_id FROM budgets WHERE ${budgetSc.whereClause} AND month = ?`,
  ).bind(...budgetSc.binds, monthStart).all<{ amount_cents: number; category_id: string }>());

  // Budget-method check (Sprint 2): the setup row + the read-time income
  // overlay (lib/budget-methods/income.ts) — the household-summed profile
  // take-home wins over the stored setup income, so monthlyIncomeCents and
  // payYourselfFirstData below are EFFECTIVE values and the hero can never
  // contradict the method surfaces / pace alerts (which read via
  // dbGetBudgetSetup). Row construction + overlay mirror dbGetBudgetSetup
  // exactly; the query stays inline ONLY because the gap-review banner needs
  // the RAW method_data string, which the shared helper doesn't expose.
  // NOTE: active = archived_at IS NULL AND cancelled_at IS NULL — archived
  // rows are method-change history; cancelled rows belong to a lapsed
  // subscription (cleared or expired by the reactivation lifecycle).
  // Household partner view (Gap 2): the setup row read here — and every
  // method surface it gates — belongs to the BUDGET OWNER. For solo users and
  // owners budgetOwnerId === userId, so nothing changes.
  const budgetSetupP: Promise<(BudgetSetupRow & { rawMethodData: string | null }) | null> =
    (async () => {
      const [row, profileTakeHomeCents] = await Promise.all([
        env.DB_CORE
          .prepare(
            `SELECT id, user_id, budget_method, setup_version, monthly_income_cents,
                    method_data, completed_at, created_at, updated_at
             FROM budget_setup WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NULL LIMIT 1`,
          )
          .bind(budgetView.budgetOwnerId)
          .first<{
            id: string;
            user_id: string;
            budget_method: BudgetSetupRow["budgetMethod"];
            setup_version: number;
            monthly_income_cents: number | null;
            method_data: string | null;
            completed_at: string | null;
            created_at: string;
            updated_at: string;
          }>(),
        resolveProfileTakeHomeCents(env.DB_CORE, budgetView.budgetOwnerId),
      ]);
      if (!row) return null;
      const draft = {
        id:                    row.id,
        userId:                row.user_id,
        budgetMethod:          row.budget_method,
        setupVersion:          row.setup_version,
        monthlyIncomeCents:    row.monthly_income_cents,
        incomeSource:          (row.monthly_income_cents !== null ? "setup" : null) as "setup" | null,
        methodData:            parseMethodData(row.method_data),
        zeroBasedData:         parseZeroBasedMethodData(row.method_data),
        fiftyThirtyTwentyData: parseFiftyThirtyTwentyMethodData(row.method_data),
        customData:            parseCustomMethodData(row.method_data),
        payYourselfFirstData:  parsePayYourselfFirstMethodData(row.method_data),
        envelopeData:          parseEnvelopeMethodData(row.method_data),
        completedAt:           row.completed_at,
        createdAt:             row.created_at,
        updatedAt:             row.updated_at,
      };
      // A PYF target on the GROSS basis needs the declared gross + pre-tax to
      // resolve; every other method (and the take-home basis) skips the read.
      const pyfBasis = draft.payYourselfFirstData.savings_target_basis;
      const basisCtx = pyfBasis === "gross"
        ? await resolveSavingsBasisContext(budgetView.budgetOwnerId, env, "gross", profileTakeHomeCents)
            .catch(() => null)
        : null;
      const setup = applyProfileTakeHome(draft, profileTakeHomeCents, basisCtx);
      return { ...setup, rawMethodData: row.method_data };
    })();

  // Existing-user migration guard (migration 0089): role + the one-time
  // welcome-back prompt stamp, read alongside the setup row. One PK read.
  // reactivated_at/last_active_method drive the 24h post-reactivation
  // welcome-back banner (Gap 5) — same PK read, no extra query.
  // getting_started_dismissed rides on the same PK read — it used to be a
  // second standalone `profiles` query for the below-fold checklist.
  const migrationGuardP = env.DB_CORE
    .prepare("SELECT role, setup_prompted_at, reactivated_at, last_active_method, getting_started_dismissed FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ role: string | null; setup_prompted_at: string | null; reactivated_at: string | null; last_active_method: string | null; getting_started_dismissed: number }>()
    .catch(() => null);

  const goalsResP = withD1Retry(() => env.DB_CORE.prepare(
    `SELECT g.id, g.name, g.type, g.emoji, g.target_amount_cents, g.current_amount_cents,
            g.target_date, g.account_id, g.starting_balance_cents,
            a.current_balance_cents AS account_balance_cents
     FROM goals g
     LEFT JOIN accounts a ON a.id = g.account_id
     WHERE ${goalSc.whereClause.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id")} AND g.status = 'active' AND g.archived_at IS NULL`,
  ).bind(...goalSc.binds).all<{ id: string; name: string; type: string; emoji: string | null; target_amount_cents: number; current_amount_cents: number; target_date: string | null; account_id: string | null; starting_balance_cents: number | null; account_balance_cents: number | null }>());

  const recentTxnsRawP = ledgerForUser(userId, env).prepare(
    `SELECT id, date, name, merchant_name, merchant_name_normalized, merchant_logo_url, amount_cents, category_id
     FROM transactions WHERE ${recentSc.whereClause}
     ORDER BY date DESC, created_at DESC LIMIT 5`,
  ).bind(...recentSc.binds).all<{ id: string; date: string; name: string; merchant_name: string | null; merchant_name_normalized: string | null; merchant_logo_url: string | null; amount_cents: number; category_id: string | null }>();

  // KV-cached (lib/dashboard-agg-cache.ts) — the 6-month cash-flow trend and
  // the prior-3-month spend aggregate are the two heaviest ledger scans on this
  // page; both are month-keyed + household-scoped and busted on every txn write
  // via invalidateRecurringCaches. Wrapped as { results } to preserve the
  // existing DashboardBelowFold prop contract.
  const cashFlowAggP = getDashboardCashflowAgg(userId, env, scope, transferIds, sixMonthsAgo)
    .then((results) => ({ results }));

  const snapshotsResP = withD1Retry(() => env.DB_CORE.prepare(
    // GROUP BY month: each household member writes a snapshot of the SAME
    // household net worth under their own user_id, so a 2-person household has
    // up to 2 identical rows per month. Collapse to one row per month (else the
    // 24-row window spans ~12 months and the trend shows doubled points).
    `SELECT month, net_worth_cents, assets_cents, debts_cents
     FROM net_worth_snapshots WHERE ${nwSc.whereClause}
     GROUP BY month
     ORDER BY month DESC LIMIT 24`,
  ).bind(...nwSc.binds).all<{ month: string; net_worth_cents: number; assets_cents: number; debts_cents: number }>());

  const coachConnectionRowP = env.DB_CORE.prepare(
    "SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1",
  ).bind(userId).first<{ id: string }>().catch(() => null);

  // Gates the compact "FIRE Plan" nudge card below the fold — fails closed
  // (card just doesn't render) rather than blocking/erroring the dashboard.
  const isPlusP = isPlusTier(userId, env).catch(() => false);

  const coachNudgeDismissedP = env.KV_CACHE.get(`coach_nudge_dismissed:${userId}`).catch(() => null);

  // Coach-issued invoices for the top-of-dashboard "you have an invoice" prompt
  // (the discoverability surface — the notification/email link to a settings
  // sub-page a client may never open). Client-scoped read; auto-hides when
  // nothing is outstanding. Best-effort so it never blocks the hero.
  const clientInvoicesP = dbListClientInvoices(userId, ["sent", "overdue"]).catch(() => []);

  const cachedCategoriesP = getCategoriesForScope(scope.userIds, env);

  const upcomingRecurringP = getRecurringForUser(userId, env, timezone);

  const prevAggRawP = getDashboardPrevAgg(userId, env, scope, transferIds, threeMonthsBackStart, monthStart)
    .then((results) => ({ results }));

  // Current-month online-vs-in-store spend breakdown (Plaid payment_channel,
  // migration 0140). Same KV-cache/invalidation contract as cashflow/prevAgg.
  const channelAggP = getDashboardChannelAgg(userId, env, scope, transferIds, monthStart)
    .then((results) => ({ results }));

  const roundupWindowTxnsP = ledgerForUser(userId, env).prepare(
    `SELECT amount_cents, date FROM transactions
     WHERE ${recentSc.whereClause} AND date >= ? AND amount_cents > 0`,
  ).bind(...recentSc.binds, sevenDaysAgoIso).all<{ amount_cents: number; date: string }>();

  // Wealth-building rollup (saving + investing transfers this month). Reuses the
  // already-resolved household scope; auto-hides when nothing was set aside.
  const wealthBuildingP = getWealthBuildingTotals(userId, 1, env, scope).catch(() => null);

  // The pre-tax half of the same card — 401(k)/match/HSA never appear as
  // transactions, so the transfer rollup above structurally cannot see them.
  // Prorated onto the card's month-to-date window at render (both figures must
  // share a basis). Best-effort: a failure just renders the transfers-only card.
  const wealthPretaxP = loadHouseholdPretax(userId, env)
    .then((p) => (p.hasData ? proratePretaxForWindow(p, 1) : null))
    .catch(() => null);

  const winRowP = winWeekStart
    ? env.DB_CORE.prepare(
        `SELECT win_type, win_title, win_narrative, week_start
         FROM weekly_wins
         WHERE user_id IN (${recentSc.binds.map(() => "?").join(",")}) AND week_start = ?
         ORDER BY created_at DESC LIMIT 1`,
      ).bind(...recentSc.binds, winWeekStart).first<{ win_type: string; win_title: string; win_narrative: string; week_start: string }>().catch(() => null)
    : Promise.resolve(null);

  const winDismissedRawP = winWeekStart
    ? env.KV_CACHE.get(`win_dismissed:${userId}:${winWeekStart}`).catch(() => null)
    : Promise.resolve(null);

  const hasCategoryRuleRowP = env.DB_CORE.prepare(
    `SELECT 1 AS x FROM category_rules WHERE ${householdScopeSql(scope, "user_id").whereClause} LIMIT 1`,
  ).bind(...householdScopeSql(scope, "user_id").binds).first<{ x: number }>().catch(() => null);

  // Derived from the migration-guard PK read above — keeps the
  // DashboardBelowFold prop contract without a second profiles query.
  const getStartedRowP = migrationGuardP.then((r) =>
    r ? { getting_started_dismissed: r.getting_started_dismissed } : null,
  );

  const dismissedHintsP = getDismissedHints(userId, env).catch(() => new Set<string>());

  const seededInsightP = getCachedInsight(userId, env).catch(() => null);
  const seededHealthScoreP = getSeededHealthScore(userId, env).catch(() => null);

  // ── Await only the hero-critical subset ──
  const [
    accountsRes, currentMonthTxns, budgetsRaw, goalsRes, snapshotsRes,
    cachedCategories, upcomingRecurring, winRow, winDismissedRaw,
    seededInsight, seededHealthScore, budgetSetupRow, migrationGuardRow,
    clientInvoices,
  ] = await Promise.all([
    accountsResP, currentMonthTxnsP, budgetsRawP, goalsResP, snapshotsResP,
    cachedCategoriesP, upcomingRecurringP, winRowP, winDismissedRawP,
    seededInsightP, seededHealthScoreP, budgetSetupP.catch(() => null),
    migrationGuardP, clientInvoicesP,
  ]);

  // Universal setup fallback: a consumer with NO active budget_setup row
  // never sees a method-less dashboard — first visit goes to the one-time
  // welcome-back interstitial, later visits to the method picker (which
  // routes locked/resuming users into their flow). A row in progress keeps
  // the Sprint-5 "Setup in progress" card below instead.
  if (migrationGuardRow) {
    const guardTarget = setupGuardRedirect({
      role:            migrationGuardRow.role,
      hasActiveSetup:  !!budgetSetupRow,
      setupPromptedAt: migrationGuardRow.setup_prompted_at,
    });
    if (guardTarget) redirect(guardTarget);
  }

  // METHOD_NOT_IMPLEMENTED (Gap 7): a COMPLETED setup whose stored method
  // isn't a supported value is a data-integrity issue — log it (grouped per
  // method string in Sentry) and show the "needs to be reset" card below
  // instead of a silently method-less dashboard. Not a redirect: the picker
  // bounces completed setups back here, and the settings change flow is the
  // correct repair path (it archives the broken row properly).
  const methodUnsupported =
    !!budgetSetupRow?.completedAt &&
    !(BUDGET_METHODS as readonly string[]).includes(budgetSetupRow.budgetMethod);
  if (methodUnsupported && budgetSetupRow) {
    captureException(new Error("budget_setup has unsupported method"), {
      source:      "app/dashboard",
      userId,
      fingerprint: ["method_not_implemented", budgetSetupRow.budgetMethod],
      extra:       { method: budgetSetupRow.budgetMethod },
    });
  }

  // Method-aware engagement event. is_partner = household member viewing the
  // owner's shared budget; method null = setup still in progress.
  trackEvent(env, "dashboard.viewed", {
    user_id: userId,
    method:
      budgetSetupRow && (BUDGET_METHODS as readonly string[]).includes(budgetSetupRow.budgetMethod)
        ? budgetSetupRow.budgetMethod
        : null,
    is_partner: scope.isShared && scope.ownerId !== null && scope.ownerId !== userId,
  });

  // Post-reactivation welcome-back banner (Gap 5): first 24h after a
  // resubscribe. The Plaid-reconnect prompt rides on it when the cancellation
  // revoked all Items (reconnect happens on /app/accounts via Plaid Link).
  const reactivatedAtMs = migrationGuardRow?.reactivated_at
    ? Date.parse(migrationGuardRow.reactivated_at)
    : NaN;
  const justReactivated =
    Number.isFinite(reactivatedAtMs) && now.getTime() - reactivatedAtMs < 24 * 3_600_000;
  const reactivatedMethodName = (() => {
    const raw = budgetSetupRow?.budgetMethod ?? migrationGuardRow?.last_active_method;
    return raw && (BUDGET_METHODS as readonly string[]).includes(raw)
      ? BUDGET_METHOD_INFO[raw as (typeof BUDGET_METHODS)[number]].name
      : null;
  })();
  const reactivationNeedsPlaid = justReactivated
    ? !(await env.DB_CORE
        .prepare("SELECT 1 AS hit FROM plaid_items WHERE user_id = ? AND status != 'disconnected' LIMIT 1")
        .bind(userId)
        .first<{ hit: number }>()
        .catch(() => null))
    : false;

  const showPlanAhead = budgetSetupRow?.budgetMethod === "plan_ahead" && !!budgetSetupRow.completedAt;
  const showZeroBased = budgetSetupRow?.budgetMethod === "zero_based" && !!budgetSetupRow.completedAt;
  const showFiftyThirtyTwenty = budgetSetupRow?.budgetMethod === "fifty_thirty_twenty" && !!budgetSetupRow.completedAt;
  const showCustom = budgetSetupRow?.budgetMethod === "custom" && !!budgetSetupRow.completedAt;
  const showPayYourselfFirst = budgetSetupRow?.budgetMethod === "pay_yourself_first" && !!budgetSetupRow.completedAt;
  const showEnvelope = budgetSetupRow?.budgetMethod === "envelope" && !!budgetSetupRow.completedAt;

  // Mid-method-change "Setup in progress" state (Sprint 5): the active setup
  // row exists but isn't complete — never a blank method section.
  const setupInProgressMethod =
    budgetSetupRow && !budgetSetupRow.completedAt &&
    (IMPLEMENTED_METHODS as readonly string[]).includes(budgetSetupRow.budgetMethod)
      ? (budgetSetupRow.budgetMethod as (typeof IMPLEMENTED_METHODS)[number])
      : null;

  // Post-restore gap review (Sprint 5): transactions dated between the
  // archive and the restore were mapped under the abandoned method — flag
  // them for manual review (never auto-remapped). Dismissible per restore.
  // Reads the RAW method_data string — the gap_review marker isn't part of
  // any method's parsed view.
  const gapReview = budgetSetupRow?.completedAt
    ? parseGapReview(budgetSetupRow.rawMethodData)
    : null;
  const dismissedHintsForGap = gapReview ? await dismissedHintsP : null;
  const showGapReview =
    !!gapReview && !dismissedHintsForGap?.has(gapReviewHintKey(gapReview.gap_review_to));

  const accounts = accountsRes.results ?? [];
  const goals = goalsRes.results ?? [];
  const snapshots = snapshotsRes.results ?? [];
  const currentMonthRows = currentMonthTxns.results ?? [];
  const budgetRows = budgetsRaw.results ?? [];

  const catMap = new Map<string, CatRow>(
    cachedCategories.map((c) => [c.id, { id: c.id, name: c.name, icon: c.icon, color: c.color, is_income: c.is_income }]),
  );

  const spendRows  = currentMonthRows.filter((t) => t.amount_cents > 0);
  const incomeTxns = currentMonthRows.filter((t) => t.amount_cents < 0);

  const hasData = accounts.length > 0;

  const { assetsCents: totalAssets, debtsCents: totalDebt, netWorthCents: netWorth } =
    computeNetWorthFromAccounts(
      accounts.map((a) => ({ type: a.type, subtype: a.subtype, balanceCents: a.current_balance_cents })),
    );

  const snapshotExistsThisMonth = snapshots.some((s) => s.month === monthStart);
  if (hasData && !snapshotExistsThisMonth) {
    upsertNetWorthSnapshot(netWorth, totalAssets, totalDebt).catch(() => {});
  }

  const totalSpent  = spendRows.reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome = incomeTxns.reduce((s, t) => s + Math.abs(t.amount_cents), 0);
  const totalBudgeted = budgetRows
    .filter((b) => !catMap.get(b.category_id)?.is_income)
    .reduce((s, b) => s + b.amount_cents, 0);

  // ── Safe-to-Spend (hero stat strip) ──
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
  const genericSafeToSpend = totalIncome - totalSpent - upcomingBillsTotal - earmarked.totalMonthlyCents;

  // Pay Yourself First substitution (method-aware surfaces): the method
  // defines exactly one spendable number — available-to-spend (income −
  // savings target). Showing the generic estimate beside the PYF section's
  // number put two different answers to "what can I spend?" on one screen.
  // The hero shows the method's number minus month-to-date spend instead.
  // payYourselfFirstData is the OVERLAID view — available_to_spend_cents is
  // recomputed from the effective income, matching the PYF dashboard and the
  // pace alerts (never the stale stored value).
  const pyfHeroData =
    budgetSetupRow?.budgetMethod === "pay_yourself_first" && budgetSetupRow.completedAt
      ? budgetSetupRow.payYourselfFirstData
      : null;
  const pyfHero = pyfHeroData !== null && pyfHeroData.available_to_spend_cents > 0;
  // PYF subtracts BUDGET-JUDGMENT spend — one-off rows (excluded_from_rate = 1)
  // don't count against available-to-spend, matching the PYF dashboard/summary
  // route and the canonical helper (lib/budget/safe-to-spend.ts). totalSpent
  // stays the cash-flow figure for the stat strip's Spent cell, the generic
  // estimate, and month pace (the health score grades the same basis).
  const pyfSpent = pyfHero
    ? spendRows.reduce((s, t) => s + (t.excluded_from_rate === 1 ? 0 : t.amount_cents), 0)
    : 0;
  const safeToSpend = pyfHero
    ? pyfHeroData!.available_to_spend_cents - pyfSpent
    : genericSafeToSpend;

  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysElapsed = now.getDate();
  const daysLeft    = Math.max(1, daysInMonth - daysElapsed + 1);
  const safePerDay  = Math.round(safeToSpend / daysLeft);

  // ── Month pace (hero spending cell) — spend vs the plan prorated to today,
  //    method-aware via methodBudget (available-to-spend for PYF, assigned
  //    income for zero-based, …), falling back to the legacy budgets-table
  //    total for classic users. Same framing the health score grades, so the
  //    two surfaces tell one story. ──
  const mb = methodBudget(budgetSetupRow);
  const monthPace = computeMonthPace({
    spentCents:  totalSpent,
    planCents:   mb.known ? mb.budgetedCents : totalBudgeted,
    planNoun:    mb.known ? mb.noun : "budgeted",
    daysElapsed,
    daysInMonth,
  });

  // ── Safe-to-spend breakdown (tap-to-see-the-math popover) ──
  const safeToSpendParts: SafeToSpendParts = pyfHero
    ? {
        kind:               "pyf",
        incomeCents:        budgetSetupRow?.monthlyIncomeCents ?? 0,
        savingsTargetCents: pyfHeroData!.savings_target_cents,
        availableCents:     pyfHeroData!.available_to_spend_cents,
        // Judgment spend, so available − spent === the hero figure above.
        spentCents:         pyfSpent,
      }
    : {
        kind:               "default",
        incomeCents:        totalIncome,
        spentCents:         totalSpent,
        upcomingBillsCents: upcomingBillsTotal,
        earmarkedCents:     earmarked.totalMonthlyCents,
      };

  // ── Net-worth month-over-month delta ──
  const latestSnap = snapshots[0] ?? null;
  const prevSnap   = latestSnap?.month === monthStart ? (snapshots[1] ?? null) : latestSnap;
  const netWorthMoMDelta = prevSnap ? netWorth - prevSnap.net_worth_cents : null;
  const netWorthMoMPct   = prevSnap && prevSnap.net_worth_cents !== 0
    ? (netWorthMoMDelta! / Math.abs(prevSnap.net_worth_cents)) * 100
    : null;

  // ── Net-worth milestone (round-number ladder + all-time high) ──
  // Reuses the snapshots already loaded — `priorSnaps` excludes the current
  // month so a crossing is measured against history, not this month's own
  // upsert. `netWorth` is the live current value (the snapshot for this month
  // may still be in flight from the fire-and-forget upsert above). The dismiss
  // flag is a single KV point read, only when a milestone actually qualifies.
  const priorSnaps = (latestSnap?.month === monthStart ? snapshots.slice(1) : snapshots);
  const milestone = detectNetWorthMilestone(
    netWorth,
    priorSnaps.reduce((mx, s) => Math.max(mx, s.net_worth_cents), 0),
    priorSnaps[0]?.net_worth_cents ?? 0,
  );
  const milestoneDismissed = milestone
    ? (await env.KV_CACHE.get(`nw_milestone_dismissed:${userId}:${milestone.key}`).catch(() => null)) === "1"
    : false;

  if (!hasData) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-20 text-center">
        {inviteError && (
          <div className="mb-8 text-left">
            <HouseholdInviteError reason={inviteError} />
          </div>
        )}
        <div className="w-16 h-16 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-5">
          <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 21h18M5 21V10m4 11V10m6 11V10m4 11V10M3 10l9-7 9 7" />
          </svg>
        </div>
        <Heading level={2} className="mb-2">Welcome to Compound</Heading>
        <p className="text-gray-500 dark:text-ink-50/65 text-sm mb-8 max-w-md mx-auto leading-relaxed">
          Connect a bank account to start. Compound pulls your last 90 days of transactions
          automatically and builds your dashboard around what it finds — net worth, spending,
          budgets, and goals.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href="/app/accounts" className="inline-block bg-brand-green dark:bg-pine-deep text-white font-semibold px-7 py-3 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm">
            Connect a bank →
          </Link>
        </div>
      </div>
    );
  }

  return (
    <PageShell width="wide" className="space-y-6">
      <PageHeader eyebrow="Money" title="Dashboard" />

      {/* ── Stat strip — the at-a-glance hero. Flushed first, ahead of every
            transient banner, so the number that matters is the first thing
            painted. ── */}
      <DashboardStatStrip
        netWorth={netWorth}
        netWorthMoMDelta={netWorthMoMDelta}
        netWorthMoMPct={netWorthMoMPct}
        totalAssets={totalAssets}
        totalDebt={totalDebt}
        safeToSpend={safeToSpend}
        safePerDay={safePerDay}
        pyfHero={pyfHero}
        daysLeft={daysLeft}
        totalIncome={totalIncome}
        totalSpent={totalSpent}
        monthLabel={monthLabel}
        pace={monthPace}
        stsParts={safeToSpendParts}
      />

      {/* ── Household-invite redemption failure (Gap 7) — redemption runs
            silently in the auth callback, so the explanation lands here ── */}
      {inviteError && <HouseholdInviteError reason={inviteError} />}

      {/* ── Household partner view indicator (Gap 2) — prevents confusion
            when a partner logs in and sees the shared household budget ── */}
      {budgetView.isPartnerView && (
        <div className="flex items-center gap-2 rounded-xl bg-off-white dark:bg-ink-800 border border-stone-200/70 dark:border-white/8 px-4 py-2.5">
          <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4 shrink-0 text-brand-green dark:text-emerald-400" aria-hidden="true">
            <path d="M10 2 2.5 8.5V17a1 1 0 0 0 1 1H8v-5h4v5h4.5a1 1 0 0 0 1-1V8.5L10 2Z" />
          </svg>
          <p className="text-sm text-gray-600 dark:text-ink-50/65">
            You&apos;re viewing {budgetView.ownerName ? <strong className="font-semibold text-brand-black dark:text-ink-50">{budgetView.ownerName}&apos;s</strong> : "your household's"} budget
            — shared with you as a household member.
          </p>
        </div>
      )}

      {/* ── Post-reactivation welcome back (Gap 5; first 24h) ── */}
      {justReactivated && (
        <div className="rounded-2xl border border-emerald-200 dark:border-emerald-400/30 bg-emerald-50 dark:bg-ink-800 p-5">
          <h2 className="text-base font-bold text-brand-black dark:text-ink-50">
            Welcome back!{" "}
            {reactivatedMethodName
              ? `Your ${reactivatedMethodName} setup has been restored.`
              : "Your account is active again."}
          </h2>
          {reactivationNeedsPlaid && (
            <div className="mt-3 flex flex-col sm:flex-row sm:items-center gap-3">
              <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                Reconnect your bank accounts to resume transaction tracking.
              </p>
              <Link
                href="/app/accounts"
                className="inline-flex items-center justify-center px-4 py-2 min-h-11 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/90 transition-colors shrink-0"
              >
                Reconnect
              </Link>
            </div>
          )}
        </div>
      )}

      {/* ── Outstanding coach invoice (v1 coach payments) — the prominent
            discoverability surface; renders nothing when nothing is due. ── */}
      <OutstandingInvoiceBanner invoices={clientInvoices} />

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

      {/* Net-worth milestone (round-number ladder + all-time high) now renders
          adjacent to the net-worth trend chart in <DashboardCharts> — see
          netWorthMilestone/netWorthMilestoneInitiallyDismissed passed to
          <DashboardBelowFold> below — instead of up here, so the three
          net-worth "lenses" (this stat strip, the milestone, the trend) read
          as one cluster instead of three separately-placed surfaces. */}

      {/* ── Budget health score + this-week insight (seeded, self-fetch) ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <BudgetHealthScore initialData={seededHealthScore ?? undefined} />
        <SpendingInsightCard initialData={seededInsight ?? undefined} />
      </div>

      {/* ── Unsupported stored method (Gap 7) — needs a reset ── */}
      {methodUnsupported && !budgetView.isPartnerView && (
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6" role="alert">
          <h2 className="text-lg font-bold text-brand-black dark:text-ink-50">
            Your budget method needs to be reset
          </h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mt-1">
            Something about your budget setup is out of date. Choose a method to continue —
            your transactions and accounts are unaffected.
          </p>
          <Link
            href="/app/settings/budget-method"
            className="inline-block mt-4 px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity"
          >
            Choose a method
          </Link>
        </div>
      )}

      {/* ── Mid-method-change setup state (Sprint 5) ── */}
      {setupInProgressMethod && (
        <Card bordered className="p-6">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Setup in progress</p>
          <h2 className="text-lg font-bold text-brand-black dark:text-ink-50">
            You&apos;re setting up {BUDGET_METHOD_INFO[setupInProgressMethod].name}
          </h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mt-1">
            {budgetView.isPartnerView
              ? "Your household's budget setup is still in progress — it'll appear here once it's finished."
              : "Pick up where you left off — the flow resumes at your last completed step."}
          </p>
          {!budgetView.isPartnerView && (
            <Link
              href={METHOD_ONBOARDING_PATH[setupInProgressMethod]}
              className="inline-block mt-4 px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity"
            >
              Continue setup
            </Link>
          )}
        </Card>
      )}

      {/* ── Post-restore gap review (Sprint 5) ── */}
      {showGapReview && gapReview && (
        <ProactiveHint
          hintKey={gapReviewHintKey(gapReview.gap_review_to)}
          title="Some transactions need to be categorized"
          tone="warning"
        >
          Transactions from {gapReview.gap_review_from} to {gapReview.gap_review_to} came
          in while you were trying a different budget method, so they aren&apos;t sorted
          into your restored plan. Review them when you have a moment — nothing was lost.
        </ProactiveHint>
      )}

      {/* ── Plan-ahead (three buckets) plan band (method-aware) — the method
            has no self-fetching dashboard component (the classic budget page
            IS its day-to-day surface); the band frames the plan here exactly
            like it does on /app/budget. ── */}
      {showPlanAhead && budgetSetupRow && (
        <PlanAheadBucketBand
          data={budgetSetupRow.methodData}
          monthlyIncomeCents={budgetSetupRow.monthlyIncomeCents}
        />
      )}

      {/* ── Zero-based budget view (method-aware; Sprint 2) ── */}
      {showZeroBased && <ZeroBasedDashboard />}

      {/* ── 50/30/20 budget view (method-aware; Sprint 3) ── */}
      {showFiftyThirtyTwenty && <FiftyThirtyTwentyDashboard />}

      {/* ── Custom (coach-defined) budget view (method-aware; Sprint 4) ── */}
      {showCustom && <CustomDashboard />}

      {/* ── Pay Yourself First view (method-aware; Sprint 6) ── */}
      {showPayYourselfFirst && <PayYourselfFirstDashboard />}

      {/* ── Envelope view (method-aware; Sprint 7) ── */}
      {showEnvelope && <EnvelopeDashboard />}

      {/* ── Everything below the fold streams in once its data resolves ── */}
      <Suspense fallback={<BelowFoldSkeleton />}>
        <DashboardBelowFold
          userId={userId}
          env={env}
          monthStart={monthStart}
          monthLabel={monthLabel}
          categories={cachedCategories}
          currentMonthRows={currentMonthRows}
          budgetRows={budgetRows}
          goals={goals}
          snapshots={snapshots}
          accountsCount={accounts.length}
          upcomingRecurring={upcomingRecurring}
          netWorthMilestone={milestone ? { key: milestone.key, title: milestone.title, narrative: milestone.narrative } : null}
          netWorthMilestoneInitiallyDismissed={milestoneDismissed}
          recentTxnsP={recentTxnsRawP}
          cashFlowAggP={cashFlowAggP}
          prevAggRawP={prevAggRawP}
          channelAggP={channelAggP}
          roundupWindowTxnsP={roundupWindowTxnsP}
          wealthBuildingP={wealthBuildingP}
          wealthPretaxP={wealthPretaxP}
          coachConnectionRowP={coachConnectionRowP}
          coachNudgeDismissedP={coachNudgeDismissedP}
          hasCategoryRuleRowP={hasCategoryRuleRowP}
          getStartedRowP={getStartedRowP}
          dismissedHintsP={dismissedHintsP}
          isPlusP={isPlusP}
        />
      </Suspense>
    </PageShell>
  );
}

/** Skeleton for the streamed below-the-fold region. Mirrors the lower half of
 *  app/(app)/app/loading.tsx so the layout doesn't shift when it resolves. */
function BelowFoldSkeleton() {
  return (
    <div className="space-y-6 animate-pulse" aria-hidden="true">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="h-64 bg-stone-100 dark:bg-ink-750 rounded-2xl" />
        <div className="h-64 bg-stone-100 dark:bg-ink-750 rounded-2xl" />
      </div>
      <div className="h-28 bg-stone-100 dark:bg-ink-750 rounded-2xl" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="h-56 bg-stone-100 dark:bg-ink-750 rounded-2xl" />
        <div className="h-56 bg-stone-100 dark:bg-ink-750 rounded-2xl" />
      </div>
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none">
        <div className="px-6 py-4 border-b border-stone-100 dark:border-white/8">
          <div className="h-4 bg-stone-200 dark:bg-ink-700 rounded w-40" />
        </div>
        <div className="divide-y divide-stone-100 dark:divide-white/8">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex items-center gap-4 px-6 py-3.5">
              <div className="w-9 h-9 bg-stone-100 dark:bg-ink-750 rounded-xl shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3.5 bg-stone-200 dark:bg-ink-700 rounded w-36" />
                <div className="h-3 bg-stone-100 dark:bg-ink-750 rounded w-24" />
              </div>
              <div className="h-4 bg-stone-200 dark:bg-ink-700 rounded w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * At-a-glance summary band at the very top of the dashboard.
 */
function DashboardStatStrip({
  netWorth,
  netWorthMoMDelta,
  netWorthMoMPct,
  totalAssets,
  totalDebt,
  safeToSpend,
  safePerDay,
  pyfHero,
  daysLeft,
  totalIncome,
  totalSpent,
  monthLabel,
  pace,
  stsParts,
}: {
  netWorth: number;
  netWorthMoMDelta: number | null;
  netWorthMoMPct: number | null;
  totalAssets: number;
  totalDebt: number;
  safeToSpend: number;
  safePerDay: number;
  /** Pay Yourself First substitution: safeToSpend is the method's
   *  available-to-spend minus month spend — relabel + retooltip. */
  pyfHero?: boolean;
  daysLeft: number;
  totalIncome: number;
  totalSpent: number;
  monthLabel: string;
  /** Month-pace framing for the spending cell (method-aware plan). */
  pace: MonthPace;
  /** Line items behind the safe-to-spend figure (breakdown popover). */
  stsParts: SafeToSpendParts;
}) {
  return (
    <div className="bg-brand-green-light dark:bg-ink-800 rounded-2xl border border-brand-green/15 dark:border-white/8 shadow-sm dark:shadow-none overflow-hidden grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-brand-green/10 dark:divide-white/8">
      {/* Net Worth — headline */}
      <div className="px-5 py-4 sm:py-5">
        <p className="text-[11px] font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65 mb-1">Net Worth</p>
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <p className="text-2xl sm:text-3xl font-bold text-brand-black dark:text-ink-50 tabular-nums break-words">{fmt(netWorth)}</p>
          {netWorthMoMDelta !== null && netWorthMoMDelta !== 0 && (
            <span
              className={`inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums ${
                netWorthMoMDelta > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
              }`}
              title="vs. last month"
            >
              {netWorthMoMDelta > 0 ? "▲" : "▼"} {fmtDelta(netWorthMoMDelta)}
              {netWorthMoMPct !== null && Number.isFinite(netWorthMoMPct) && (
                <span className="text-gray-500 dark:text-ink-50/65">({fmtPct(netWorthMoMPct)})</span>
              )}
            </span>
          )}
        </div>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1 tabular-nums">
          Assets {fmt(totalAssets)} · Debt {fmt(totalDebt)}
        </p>
      </div>

      {/* Safe to Spend */}
      <div className="px-5 py-4 sm:py-5">
        {totalIncome > 0 || pyfHero ? (
          <>
            <p className={`text-[11px] font-bold uppercase tracking-widest mb-1 ${
              safeToSpend >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
            }`}>
              {pyfHero
                ? safeToSpend >= 0 ? "Available to Spend" : "Past Your Available"
                : safeToSpend >= 0 ? "Safe to Spend" : "Over Your Plan"}
              <SafeToSpendBreakdown parts={stsParts} totalCents={safeToSpend} monthLabel={monthLabel} />
            </p>
            <p className={`text-2xl sm:text-3xl font-bold tabular-nums ${
              safeToSpend >= 0 ? "text-brand-black dark:text-ink-50" : "text-rose-700 dark:text-rose-300"
            }`}>
              {fmt(Math.abs(safeToSpend))}
            </p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1 tabular-nums">
              {safeToSpend >= 0
                ? <>≈ {fmt(Math.max(0, safePerDay))}/day · {daysLeft} day{daysLeft === 1 ? "" : "s"} left</>
                : pyfHero
                  ? <>Spent past {monthLabel}&apos;s available amount</>
                  : <>Committed more than {monthLabel}&apos;s income</>}
            </p>
          </>
        ) : (
          <>
            <p className="text-[11px] font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65 mb-1">Safe to Spend</p>
            <p className="text-2xl sm:text-3xl font-bold text-gray-300 dark:text-ink-50/40 tabular-nums">—</p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">No income detected this month yet</p>
          </>
        )}
      </div>

      {/* This month's spending — pace-framed: spend vs the plan prorated to
          today (MonthPaceMeter), so "how is the month going?" is answered at
          a glance for every method. Falls back to the plain total when no
          plan exists. */}
      <div className="px-5 py-4 sm:py-5">
        <p className="text-[11px] font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65 mb-1">
          {monthLabel} Spending · Day {pace.daysElapsed} of {pace.daysInMonth}
        </p>
        <p className="text-2xl sm:text-3xl font-bold text-brand-black dark:text-ink-50 tabular-nums">{fmt(totalSpent)}</p>
        {pace.planCents > 0 ? (
          <MonthPaceMeter pace={pace} />
        ) : (
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">No budget set</p>
        )}
      </div>
    </div>
  );
}
