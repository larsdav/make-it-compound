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
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getMonthBoundaries } from "@/lib/month-boundaries";
import { computeSafeToSpend } from "@/lib/budget/safe-to-spend";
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
  subtype: string | null;
  institution_name: string | null;
  institution_id: string | null;
  current_balance_cents: number;
  balance_updated_at: string | null;
  plaid_item_id: string | null;
  item_status: string | null;
  last_synced_at: string | null;
  transactions_update_status: string | null;
}

function accountHealth(a: AccountRow): "healthy" | "stale" | "reauth" {
  if (!a.plaid_item_id) return "healthy";
  if (a.item_status === "needs_reauth") return "reauth";
  const lastSync = a.last_synced_at ?? a.balance_updated_at;
  if (!lastSync) return "stale";
  const age = Date.now() - new Date(lastSync).getTime();
  return Number.isFinite(age) && age <= STALE_AFTER_MS ? "healthy" : "stale";
}

/** Orthogonal to accountHealth — an item mid-historical-backfill is still
 *  perfectly "healthy". Only an explicit non-final status counts; NULL
 *  (pre-migration row / item mid-first-incremental-page) never does. */
function isImportingHistory(a: AccountRow): boolean {
  return a.transactions_update_status === "INITIAL_UPDATE_COMPLETE";
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const [scope, profileRow] = await Promise.all([
      getHouseholdReadScope(user.id, env),
      env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ preferred_timezone: string | null }>(),
    ]);
    const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);

    const { monthStart, monthEnd, monthLabel } = getMonthBoundaries(profileRow?.preferred_timezone);

    const xSc = transferExclusionClause(transferIds);
    const txnSc = householdScopeSql(scope, "user_id");
    const recentSc = householdScopeSql(scope, "user_id");
    const budgetSc = householdScopeSql(scope, "user_id");
    const acctSc = householdScopeSql(scope, "user_id");
    const ledger = ledgerForUser(user.id, env);

    const [monthTxns, recentTxns, budgetsRes, accountsRes, categories, coachRow] =
      await Promise.all([
        ledger
          .prepare(
            `SELECT amount_cents, category_id, payment_channel FROM transactions
             WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
          )
          .bind(...txnSc.binds, monthStart, monthEnd, ...xSc.binds)
          .all<{ amount_cents: number; category_id: string | null; payment_channel: string | null }>(),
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
            `SELECT a.id, a.name, a.mask, a.type, a.subtype, a.institution_name, a.institution_id,
                    a.current_balance_cents, a.balance_updated_at, a.plaid_item_id,
                    pi.status AS item_status, pi.last_synced_at, pi.transactions_update_status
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
      ]);

    const catById = new Map(categories.map((c) => [c.id, c]));
    const monthRows = monthTxns.results ?? [];

    let totalSpent = 0;
    let totalIncome = 0;
    let onlineSpentCents = 0;
    let inStoreSpentCents = 0;
    const spendByCat = new Map<string, number>();
    for (const t of monthRows) {
      if (t.amount_cents > 0) {
        totalSpent += t.amount_cents;
        if (t.category_id && !catById.get(t.category_id)?.is_income) {
          spendByCat.set(t.category_id, (spendByCat.get(t.category_id) ?? 0) + t.amount_cents);
        }
        // Online-vs-in-store split (Plaid payment_channel, migration 0140).
        // Null/'other' (manual rows, pre-0140 syncs) contribute to neither —
        // channelBreakdown is omitted entirely when nothing is known yet.
        if (t.payment_channel === "online") onlineSpentCents += t.amount_cents;
        else if (t.payment_channel === "in store") inStoreSpentCents += t.amount_cents;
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

    // Safe-to-Spend — the canonical computation (lib/budget/safe-to-spend.ts),
    // shared with the web hero and the daily push so the three never drift. We
    // pass the scope, timezone, and the month totals already scanned above so
    // the helper skips re-reading them; it still resolves upcoming bills,
    // earmarked goals, and the PYF override (which also yields budgetMethod for
    // the engagement event below, sparing a second budget_setup read).
    // Safe-to-Spend is a degradable bonus — the schema marks safeToSpendCents/
    // safePerDayCents/safeToSpendSource optional ("hide the card when absent").
    // Isolate it so a transient failure in its several D1 reads (recurring /
    // goals / earmarked) can't blank the entire home aggregate, mirroring how
    // GET /api/mobile/boot isolates every best-effort read.
    const sts = await computeSafeToSpend(user.id, env, {
      scope,
      timezone: profileRow?.preferred_timezone ?? null,
      totals: { totalIncomeCents: totalIncome, totalSpentCents: totalSpent },
    }).catch((err) => {
      log.warn("safe_to_spend_failed", { userId: user.id, err });
      return null;
    });
    // Days left including today, in the profile timezone's month — derived from
    // the month boundaries (same formula as computeSafeToSpend) so it survives
    // an STS failure, since daysLeft is a required response field.
    const lastDayOfMonth = Number(monthEnd.slice(8, 10));
    const todayDayOfMonth = new Intl.DateTimeFormat("en-CA", {
      timeZone: profileRow?.preferred_timezone ?? "UTC",
      day:      "2-digit",
    }).format(new Date());
    const daysLeft = Math.max(1, lastDayOfMonth - Number(todayDayOfMonth) + 1);
    const budgetMethod = sts?.budgetMethod ?? null;

    const body = {
      month:              monthStart,
      monthLabel,
      daysLeft,
      totalSpentCents:    totalSpent,
      totalIncomeCents:   totalIncome,
      totalBudgetedCents: totalBudgeted,
      savedCents:         totalIncome - totalSpent,
      // Omitted entirely when STS failed — the client hides the card (the
      // schema marks these three optional for exactly this degrade path).
      safeToSpendCents:   sts?.safeToSpendCents,
      safePerDayCents:    sts?.safePerDayCents,
      safeToSpendSource:  sts?.safeToSpendSource,
      // Breakdown line items behind the figure (2026-07-13) — mirrors the web
      // hero's tap-to-see-the-math popover. Optional in the schema so older
      // app builds ignore it, and an STS failure omits it with the rest.
      safeToSpendBreakdown: sts
        ? sts.safeToSpendSource === "pay_yourself_first"
          ? {
              kind:               "pyf" as const,
              // available = income − target, so income re-derives exactly.
              incomeCents:        (sts.pyfAvailableCents ?? 0) + (sts.pyfSavingsTargetCents ?? 0),
              savingsTargetCents: sts.pyfSavingsTargetCents ?? 0,
              availableCents:     sts.pyfAvailableCents ?? 0,
              // Judgment spend (one-offs excluded) — the figure the override
              // subtracted, so available − spent === safeToSpendCents. The
              // cash-flow totalSpent above would break that identity whenever
              // a one-off exists.
              spentCents:         sts.pyfSpentCents ?? totalSpent,
            }
          : {
              kind:               "default" as const,
              incomeCents:        totalIncome,
              spentCents:         totalSpent,
              upcomingBillsCents: sts.upcomingBillsCents,
              earmarkedCents:     sts.earmarkedMonthlyCents,
            }
        : undefined,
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
        subtype:             a.subtype,
        institutionName:     a.institution_name,
        institutionId:       a.institution_id,
        currentBalanceCents: a.current_balance_cents,
        balanceUpdatedAt:    a.balance_updated_at,
        plaidItemId:         a.plaid_item_id,
        health:              accountHealth(a),
        // Omitted (not false) when not importing — mirrors the optional-field
        // convention used elsewhere on this response for degrade-gracefully.
        ...(isImportingHistory(a) ? { importingHistory: true } : {}),
      })),
      hasCoach: Boolean(coachRow),
      // Omitted entirely when there's no channel data this month yet — the
      // client hides the card rather than showing a misleading $0/$0 split.
      channelBreakdown: (onlineSpentCents + inStoreSpentCents) > 0
        ? { onlineCents: onlineSpentCents, inStoreCents: inStoreSpentCents }
        : undefined,
    } satisfies MobileDashboardResponse;

    // Same engagement event the web dashboard RSC fires — reuses the budget
    // method the safe-to-spend helper already resolved; is_partner = household
    // member who isn't the owner.
    trackEvent(env, "dashboard.viewed", {
      user_id: user.id,
      method:
        budgetMethod && (BUDGET_METHODS as readonly string[]).includes(budgetMethod)
          ? (budgetMethod as (typeof BUDGET_METHODS)[number])
          : null,
      is_partner: scope.isShared && scope.ownerId !== null && scope.ownerId !== user.id,
    });

    return jsonPrivate(body);
  } catch (err) {
    log.error("dashboard_failed", { userId: user.id, err });
    return serverError();
  }
}
