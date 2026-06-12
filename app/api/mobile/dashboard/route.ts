/**
 * GET /api/mobile/dashboard
 *
 * One-round-trip aggregate for the mobile home screen — the REST mirror of
 * the web dashboard's hero math (app/(app)/app/page.tsx). Returns the live
 * month's totals, top spending categories, the 5 most recent transactions,
 * account health for the status dots, and whether a coach is connected.
 *
 * Math contracts (must stay in lockstep with the web page):
 *   • Month boundaries use the profile's preferred timezone.
 *   • Spend/income are transfer-excluded via transferExclusionClause —
 *     spend = positive rows, income = |negative rows|.
 *   • totalBudgeted excludes income categories.
 *   • Household-scoped reads, same as the web dashboard.
 *
 * Account health: 'reauth' when the backing Plaid item needs re-auth,
 * 'stale' when the last sync/balance update is older than 24h, otherwise
 * 'healthy'. Manual accounts are always healthy.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getMonthBoundaries } from "@/lib/month-boundaries";
import { getRecurringForUser } from "@/lib/recurring";
import { computeEarmarked } from "@/lib/budget/earmarked";
import { decryptAccountMask } from "@/lib/encryption";
import { trackEvent } from "@/lib/analytics/events";
import { BUDGET_METHODS } from "@/lib/budget-methods/types";
import { logger } from "@/lib/log";
import type { MobileDashboardResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.mobile.dashboard" });

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

interface TxnRow {
  id: string;
  date: string;
  name: string;
  merchant_name: string | null;
  amount_cents: number;
  category_id: string | null;
  account_id: string;
  notes: string | null;
  pending: number;
  merchant_logo_url: string | null;
  created_at: string;
  excluded_from_rate: number;
}

interface AccountRow {
  id: string;
  name: string;
  mask: string | null;
  type: string;
  institution_name: string | null;
  institution_id: string | null;
  current_balance_cents: number;
  balance_updated_at: string | null;
  plaid_item_id: string | null;
  item_status: string | null;
  last_synced_at: string | null;
}

function accountHealth(a: AccountRow): "healthy" | "stale" | "reauth" {
  if (!a.plaid_item_id) return "healthy";
  if (a.item_status === "needs_reauth") return "reauth";
  const lastSync = a.last_synced_at ?? a.balance_updated_at;
  if (!lastSync) return "stale";
  const age = Date.now() - new Date(lastSync).getTime();
  return Number.isFinite(age) && age <= STALE_AFTER_MS ? "healthy" : "stale";
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const [scope, transferIds, profileRow] = await Promise.all([
      getHouseholdReadScope(user.id, env),
      getTransferCategoryIds(user.id, env),
      env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ preferred_timezone: string | null }>(),
    ]);

    const { monthStart, monthEnd, monthLabel } = getMonthBoundaries(profileRow?.preferred_timezone);

    const xSc = transferExclusionClause(transferIds);
    const txnSc = householdScopeSql(scope, "user_id");
    const recentSc = householdScopeSql(scope, "user_id");
    const budgetSc = householdScopeSql(scope, "user_id");
    const acctSc = householdScopeSql(scope, "user_id");
    const ledger = ledgerForUser(user.id, env);

    const goalSc = householdScopeSql(scope, "user_id");
    const [monthTxns, recentTxns, budgetsRes, accountsRes, categories, coachRow, upcomingRecurring, goalsRes] =
      await Promise.all([
        ledger
          .prepare(
            `SELECT amount_cents, category_id FROM transactions
             WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
          )
          .bind(...txnSc.binds, monthStart, monthEnd, ...xSc.binds)
          .all<{ amount_cents: number; category_id: string | null }>(),
        ledger
          .prepare(
            `SELECT id, date, name, merchant_name, amount_cents, category_id,
                    account_id, notes, pending, merchant_logo_url, created_at, excluded_from_rate
             FROM transactions WHERE ${recentSc.whereClause}
             ORDER BY date DESC, created_at DESC LIMIT 5`,
          )
          .bind(...recentSc.binds)
          .all<TxnRow>(),
        env.DB_CORE
          .prepare(
            `SELECT category_id, amount_cents FROM budgets
             WHERE ${budgetSc.whereClause} AND month = ?`,
          )
          .bind(...budgetSc.binds, monthStart)
          .all<{ category_id: string; amount_cents: number }>(),
        env.DB_CORE
          .prepare(
            `SELECT a.id, a.name, a.mask, a.type, a.institution_name, a.institution_id,
                    a.current_balance_cents, a.balance_updated_at, a.plaid_item_id,
                    pi.status AS item_status, pi.last_synced_at
             FROM accounts a
             LEFT JOIN plaid_items pi ON pi.id = a.plaid_item_id
             WHERE ${acctSc.whereClause.replace(/\buser_id\b/g, "a.user_id").replace(/\bhousehold_id\b/g, "a.household_id")}
               AND (a.plaid_item_id IS NULL OR pi.status IS NULL OR pi.status != 'disconnected')
             ORDER BY a.institution_name, a.name`,
          )
          .bind(...acctSc.binds)
          .all<AccountRow>(),
        getCategoriesForScope(scope.userIds, env),
        env.DB_CORE
          .prepare(
            "SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1",
          )
          .bind(user.id)
          .first<{ id: string }>(),
        // Safe-to-Spend inputs — same sources as the web dashboard hero.
        getRecurringForUser(user.id, env, profileRow?.preferred_timezone),
        env.DB_CORE
          .prepare(
            `SELECT g.id, g.name, g.type, g.target_amount_cents, g.current_amount_cents,
                    g.target_date, g.account_id, g.starting_balance_cents,
                    a.current_balance_cents AS account_balance_cents
             FROM goals g
             LEFT JOIN accounts a ON a.id = g.account_id
             WHERE ${goalSc.whereClause.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id")}
               AND g.status = 'active' AND g.archived_at IS NULL`,
          )
          .bind(...goalSc.binds)
          .all<{
            id: string;
            name: string;
            type: string;
            target_amount_cents: number;
            current_amount_cents: number;
            target_date: string | null;
            account_id: string | null;
            starting_balance_cents: number | null;
            account_balance_cents: number | null;
          }>(),
      ]);

    const catById = new Map(categories.map((c) => [c.id, c]));
    const monthRows = monthTxns.results ?? [];

    let totalSpent = 0;
    let totalIncome = 0;
    const spendByCat = new Map<string, number>();
    for (const t of monthRows) {
      if (t.amount_cents > 0) {
        totalSpent += t.amount_cents;
        if (t.category_id && !catById.get(t.category_id)?.is_income) {
          spendByCat.set(t.category_id, (spendByCat.get(t.category_id) ?? 0) + t.amount_cents);
        }
      } else if (t.amount_cents < 0) {
        totalIncome += -t.amount_cents;
      }
    }

    const budgetByCat = new Map(
      (budgetsRes.results ?? [])
        .filter((b) => !catById.get(b.category_id)?.is_income)
        .map((b) => [b.category_id, b.amount_cents]),
    );
    const totalBudgeted = [...budgetByCat.values()].reduce((s, v) => s + v, 0);

    // Top categories by spend; categories with a budget but no spend yet
    // fill remaining slots so a fresh month still shows the envelopes.
    const topIds = [...spendByCat.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
    for (const id of budgetByCat.keys()) {
      if (!topIds.includes(id)) topIds.push(id);
    }
    const topCategories = topIds.slice(0, 5).flatMap((id) => {
      const cat = catById.get(id);
      if (!cat) return [];
      return [{
        categoryId:    id,
        name:          cat.name,
        icon:          cat.icon ?? null,
        color:         cat.color ?? null,
        spentCents:    Math.max(spendByCat.get(id) ?? 0, 0),
        budgetedCents: budgetByCat.get(id) ?? 0,
      }];
    });

    // Days left including today, in the profile timezone's month.
    const lastDay = Number(monthEnd.slice(8, 10));
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: profileRow?.preferred_timezone ?? "UTC",
      day: "2-digit",
    }).format(new Date());
    const daysLeft = Math.max(1, lastDay - Number(today) + 1);

    // Safe-to-Spend — identical formula to the web dashboard hero
    // (app/(app)/app/page.tsx): this month's income minus spend, upcoming
    // unseen bills, and required monthly goal earmarks.
    const upcomingBillsTotal = upcomingRecurring.reduce((s, r) => s + (r.typicalCents ?? 0), 0);
    const earmarked = computeEarmarked(
      (goalsRes.results ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        type: g.type,
        targetAmountCents: g.target_amount_cents,
        currentAmountCents:
          g.account_id && g.account_balance_cents !== null
            ? Math.max(0, g.account_balance_cents - (g.starting_balance_cents ?? 0))
            : g.current_amount_cents,
        targetDate: g.target_date,
      })),
    );
    let safeToSpend = totalIncome - totalSpent - upcomingBillsTotal - earmarked.totalMonthlyCents;

    // Pay Yourself First substitution (web hero parity): the method defines
    // the one spendable number — available-to-spend minus month spend — so
    // the home screen never shows a second, conflicting estimate. The setup
    // row is the budget OWNER's (Gap 2); read also feeds the engagement
    // event below.
    const setupRow = await env.DB_CORE
      .prepare(
        "SELECT budget_method, completed_at, method_data FROM budget_setup WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NULL LIMIT 1",
      )
      .bind(scope.ownerId ?? user.id)
      .first<{ budget_method: string; completed_at: string | null; method_data: string | null }>()
      .catch(() => null);
    let safeToSpendSource: "default" | "pay_yourself_first" = "default";
    if (setupRow?.budget_method === "pay_yourself_first" && setupRow.completed_at) {
      const { parsePayYourselfFirstMethodData } = await import("@/lib/budget-methods/setup");
      const pyf = parsePayYourselfFirstMethodData(setupRow.method_data);
      if (pyf.available_to_spend_cents > 0) {
        safeToSpend = pyf.available_to_spend_cents - totalSpent;
        safeToSpendSource = "pay_yourself_first";
      }
    }
    const safePerDay = Math.round(safeToSpend / daysLeft);

    const body = {
      month:              monthStart,
      monthLabel,
      daysLeft,
      totalSpentCents:    totalSpent,
      totalIncomeCents:   totalIncome,
      totalBudgetedCents: totalBudgeted,
      savedCents:         totalIncome - totalSpent,
      safeToSpendCents:   safeToSpend,
      safePerDayCents:    safePerDay,
      safeToSpendSource,
      topCategories,
      recentTransactions: (recentTxns.results ?? []).map((r) => ({
        id:           r.id,
        date:         r.date,
        merchantName: r.merchant_name,
        name:         r.name,
        amountCents:  r.amount_cents,
        categoryId:   r.category_id,
        accountId:    r.account_id,
        notes:        r.notes,
        pending:      r.pending === 1,
        logoUrl:      r.merchant_logo_url,
        createdAt:    r.created_at,
        excludedFromRate: r.excluded_from_rate === 1,
      })),
      accounts: (accountsRes.results ?? []).map((a) => ({
        id:                  a.id,
        name:                a.name,
        mask:                a.mask ? decryptAccountMask(a.mask) : null,
        type:                a.type,
        institutionName:     a.institution_name,
        institutionId:       a.institution_id,
        currentBalanceCents: a.current_balance_cents,
        balanceUpdatedAt:    a.balance_updated_at,
        plaidItemId:         a.plaid_item_id,
        health:              accountHealth(a),
      })),
      hasCoach: Boolean(coachRow),
    } satisfies MobileDashboardResponse;

    // Same engagement event the web dashboard RSC fires — reuses the setup
    // row read above; is_partner = household member who isn't the owner.
    trackEvent(env, "dashboard.viewed", {
      user_id: user.id,
      method:
        setupRow && (BUDGET_METHODS as readonly string[]).includes(setupRow.budget_method)
          ? (setupRow.budget_method as (typeof BUDGET_METHODS)[number])
          : null,
      is_partner: scope.isShared && scope.ownerId !== null && scope.ownerId !== user.id,
    });

    return jsonPrivate(body);
  } catch (err) {
    log.error("dashboard_failed", { userId: user.id, err });
    return serverError();
  }
}
