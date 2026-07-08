/**
 * Ask Compound — data slice fetchers.
 *
 * The classify step (lib/ai/ask.ts) names which slices of the user's data the
 * answer model needs; each fetcher here turns one slice into a COMPACT plain-
 * text serialization for the answer prompt. Everything reuses the existing
 * aggregate helpers (envelope math, gross savings rate, recurring detection)
 * so Ask can never contradict the screens that show the same numbers.
 *
 * Contracts:
 *   • Category/amount level only — never personal names, emails, account
 *     numbers/masks, or merchant strings. Goal/debt titles are user-authored
 *     labels and stay in (they're what the user will ask about).
 *   • Every fetcher returns `null` on ANY failure — never throws. A failed
 *     slice is silently dropped from the prompt.
 *   • No model calls in here (the forecast slice deliberately does NOT use
 *     buildForecastPayload, which fires low-week AI narrations).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { logger } from "@/lib/log";
import { getBudgetEnvelopes } from "@/lib/budget/envelopes";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql, sharedResourceWhere } from "@/lib/household";
import { ledgerForUser } from "@/lib/db/ledger";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { resolveGoalCurrentCents } from "@/lib/goals";
import { resolveDebtBalanceCents } from "@/lib/debts";
import { resolveGrossSavings } from "@/lib/savings/rate";
import { getRecurringBillsForUser, getRecurringIncomeForUser } from "@/lib/recurring";

const log = logger.child({ module: "ai.ask-data" });

export const DATA_KEYS = [
  "budget_this_month",
  "top_spending_categories",
  "goals",
  "debts",
  "savings_rate",
  "forecast",
] as const;

export type DataKey = (typeof DATA_KEYS)[number];

export function isDataKey(key: unknown): key is DataKey {
  return typeof key === "string" && (DATA_KEYS as readonly string[]).includes(key);
}

const fmt = (cents: number): string =>
  `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

function utcToday(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

async function budgetThisMonth(userId: string, env: CompoundEnv): Promise<string | null> {
  try {
    const today = utcToday();
    const monthStart = `${today.toISOString().slice(0, 7)}-01`;
    const [{ budgets }, scope] = await Promise.all([
      getBudgetEnvelopes(userId, monthStart),
      getHouseholdReadScope(userId, env),
    ]);
    if (budgets.length === 0) return "Budget this month: no budget set up yet.";
    const categories = await getCategoriesForScope(scope.userIds, env);
    const nameById = new Map(categories.map((c) => [c.id, c.name]));
    const rows = budgets
      .map((b) => {
        const envelope = b.amountCents + b.rolloverCents;
        return {
          name: nameById.get(b.categoryId) ?? "Unknown",
          envelope,
          spent: b.spentCents,
          left: envelope - b.spentCents,
        };
      })
      .sort((a, b) => b.envelope - a.envelope)
      .slice(0, 5);
    const lines = rows.map((r) => `${r.name}: budgeted ${fmt(r.envelope)}, spent ${fmt(r.spent)}, ${fmt(r.left)} left`);
    return `Budget this month (${monthStart.slice(0, 7)}, top envelopes): ${lines.join("; ")}.`;
  } catch (err) {
    log.warn("fetcher_failed", { key: "budget_this_month", err });
    return null;
  }
}

async function topSpendingCategories(userId: string, env: CompoundEnv): Promise<string | null> {
  try {
    const today = utcToday();
    const end = today.toISOString().slice(0, 10);
    const start = new Date(today.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
    const scope = await getHouseholdReadScope(userId, env);
    const tSc = householdScopeSql(scope, "user_id");
    // Household transfer+reward exclusion (canonical helper) — matches the
    // household top-spending aggregate.
    const xSc = await cashflowExclusionClauseForUsers(scope.userIds, env);
    const [res, categories] = await Promise.all([
      ledgerForUser(userId, env)
        .prepare(
          `SELECT category_id, SUM(amount_cents) AS total FROM transactions
           WHERE ${tSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}
           GROUP BY category_id ORDER BY total DESC LIMIT 5`,
        )
        .bind(...tSc.binds, start, end, ...xSc.binds)
        .all<{ category_id: string | null; total: number }>(),
      getCategoriesForScope(scope.userIds, env),
    ]);
    const nameById = new Map(categories.map((c) => [c.id, c.name]));
    const rows = (res.results ?? []).filter((r) => r.total > 0);
    if (rows.length === 0) return "Top spending categories, last 30 days: no spending recorded.";
    const lines = rows.map((r) => `${r.category_id ? nameById.get(r.category_id) ?? "Uncategorized" : "Uncategorized"} ${fmt(r.total)}`);
    return `Top spending categories, last 30 days: ${lines.join("; ")}.`;
  } catch (err) {
    log.warn("fetcher_failed", { key: "top_spending_categories", err });
    return null;
  }
}

async function goals(userId: string, env: CompoundEnv): Promise<string | null> {
  try {
    // Same scoping as GET /api/goals — qualify the shared-resource clause so
    // the LEFT JOIN can't make household_id/user_id ambiguous.
    const { householdId } = await getHouseholdKey(userId, env);
    const scope = sharedResourceWhere(householdId, userId);
    const where = scope.sql
      .replace(/\buser_id\b/g, "g.user_id")
      .replace(/\bhousehold_id\b/g, "g.household_id");
    const res = await env.DB_CORE
      .prepare(
        `SELECT g.name, g.current_amount_cents, g.target_amount_cents, g.target_date,
                g.account_id, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE ${where} AND g.status = 'active' AND g.archived_at IS NULL
         ORDER BY g.created_at DESC LIMIT 5`,
      )
      .bind(...scope.binds)
      .all<{ name: string; current_amount_cents: number; target_amount_cents: number; target_date: string | null; account_id: string | null; starting_balance_cents: number | null; account_balance_cents: number | null }>();
    const rows = res.results ?? [];
    if (rows.length === 0) return "Goals: none set up.";
    const lines = rows.map((g) => {
      const current = resolveGoalCurrentCents({
        accountId:            g.account_id,
        startingBalanceCents: g.starting_balance_cents,
        accountBalanceCents:  g.account_balance_cents,
        currentAmountCents:   g.current_amount_cents,
      });
      const pct = g.target_amount_cents > 0
        ? Math.min(Math.round((current / g.target_amount_cents) * 100), 100)
        : 0;
      const due = g.target_date ? `, target date ${g.target_date}` : "";
      return `${g.name}: ${fmt(current)} of ${fmt(g.target_amount_cents)} (${pct}%)${due}`;
    });
    return `Goals: ${lines.join("; ")}.`;
  } catch (err) {
    log.warn("fetcher_failed", { key: "goals", err });
    return null;
  }
}

async function debts(userId: string, env: CompoundEnv): Promise<string | null> {
  try {
    // Household-scoped exactly like GET /api/debts and the sibling goals()
    // fetcher — debts are household-shared (0010). A user_id-only WHERE dropped
    // the partner's debts from the answer, contradicting the /app/debts screen.
    // Qualify the shared-resource clause to the `d.` alias so the LEFT JOIN
    // can't make household_id/user_id ambiguous.
    const { householdId } = await getHouseholdKey(userId, env);
    const scope = sharedResourceWhere(householdId, userId);
    const where = scope.sql
      .replace(/\buser_id\b/g, "d.user_id")
      .replace(/\bhousehold_id\b/g, "d.household_id");
    const res = await env.DB_CORE
      .prepare(
        `SELECT d.name, d.type, d.balance_cents, d.apr_basis_points, d.min_payment_cents,
                d.account_id, a.current_balance_cents AS account_balance_cents
         FROM debts d
         LEFT JOIN accounts a ON a.id = d.account_id
         WHERE ${where}`,
      )
      .bind(...scope.binds)
      .all<{ name: string; type: string; balance_cents: number; apr_basis_points: number; min_payment_cents: number; account_id: string | null; account_balance_cents: number | null }>();
    const rows = (res.results ?? [])
      .map((d) => ({
        name:    d.name,
        type:    d.type,
        balance: resolveDebtBalanceCents({
          accountId:           d.account_id,
          accountBalanceCents: d.account_balance_cents,
          balanceCents:        d.balance_cents,
        }),
        aprPct:  d.apr_basis_points / 100,
        minPay:  d.min_payment_cents,
      }))
      .sort((a, b) => b.balance - a.balance)
      .slice(0, 5);
    if (rows.length === 0) return "Debts: none tracked.";
    const lines = rows.map((d) =>
      `${d.name} (${d.type}): ${fmt(d.balance)} balance, ${d.aprPct.toFixed(2)}% APR, ${fmt(d.minPay)}/mo minimum`,
    );
    return `Debts: ${lines.join("; ")}.`;
  } catch (err) {
    log.warn("fetcher_failed", { key: "debts", err });
    return null;
  }
}

async function savingsRate(userId: string, env: CompoundEnv): Promise<string | null> {
  try {
    const { breakdown } = await resolveGrossSavings(userId, env);
    if (breakdown.grossRatePct === null && breakdown.netRatePct === null) {
      return "Savings rate: not enough income history to compute yet.";
    }
    const parts: string[] = [];
    if (breakdown.grossRatePct !== null) parts.push(`true (gross) savings rate ${breakdown.grossRatePct}%`);
    if (breakdown.netRatePct !== null) parts.push(`net cash-flow rate ${breakdown.netRatePct}%`);
    return `Savings rate (${breakdown.months}-month average): ${parts.join(", ")}; saving about ${fmt(breakdown.totalSavedCents)}/mo of ${fmt(breakdown.totalIncomeCents)}/mo income.`;
  } catch (err) {
    log.warn("fetcher_failed", { key: "savings_rate", err });
    return null;
  }
}

/** Monthly-equivalent cents for a recurring item on its detected cadence
 *  (weekly/biweekly via frequencyDays, quarterly/annual via frequencyMonths). */
function monthlyEquivalentCents(item: { typicalCents: number; frequencyMonths: number; frequencyDays: number | null }): number {
  if (item.frequencyDays) return Math.round(item.typicalCents * (30.4375 / item.frequencyDays));
  return Math.round(item.typicalCents / Math.max(1, item.frequencyMonths));
}

async function forecast(userId: string, env: CompoundEnv): Promise<string | null> {
  try {
    const scope = await getHouseholdReadScope(userId, env);
    const aSc = householdScopeSql(scope, "user_id");
    const [balanceRow, bills, income] = await Promise.all([
      env.DB_CORE
        .prepare(
          `SELECT COALESCE(SUM(current_balance_cents), 0) AS total FROM accounts
           WHERE ${aSc.whereClause} AND subtype IN ('checking','savings','money market','cd')`,
        )
        .bind(...aSc.binds)
        .first<{ total: number }>(),
      getRecurringBillsForUser(userId, env),
      getRecurringIncomeForUser(userId, env),
    ]);
    const billsMonthly = bills.reduce((s, b) => s + monthlyEquivalentCents(b), 0);
    const incomeMonthly = income.reduce((s, i) => s + monthlyEquivalentCents(i), 0);
    const liquid = balanceRow?.total ?? 0;
    return `Cash-flow outlook (next 4 weeks): liquid balance ${fmt(liquid)} across cash accounts; expected recurring income about ${fmt(incomeMonthly)}; recurring bills about ${fmt(billsMonthly)}; leaving roughly ${fmt(incomeMonthly - billsMonthly)} before everyday spending.`;
  } catch (err) {
    log.warn("fetcher_failed", { key: "forecast", err });
    return null;
  }
}

export const dataFetchers: Record<DataKey, (userId: string, env: CompoundEnv) => Promise<string | null>> = {
  budget_this_month:       budgetThisMonth,
  top_spending_categories: topSpendingCategories,
  goals,
  debts,
  savings_rate:            savingsRate,
  forecast,
};
