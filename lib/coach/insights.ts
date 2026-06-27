/**
 * Cross-client analytics for the /coach/insights dashboard.
 *
 * Reads aggregate signals across every connected client. Single-coach
 * scope — no admin-wide rollups (those live in /admin).
 *
 *   • Cached per coach for 15 min in KV so a busy coach paging the dashboard
 *     doesn't run the full aggregation every load. Cache key is dated +
 *     coach-scoped so a stale entry can't bleed into another coach.
 *   • All queries leverage existing per-user indexes — no new schema.
 *   • Cap of 100 clients sampled per metric so a Pro-tier coach with
 *     many clients never blows the worker CPU budget.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { isAssetAccount, isLiabilityAccount } from "@/schemas/domain/account";

const CACHE_TTL_SECONDS = 15 * 60;
const MAX_CLIENT_SAMPLE = 100;

// Single-flight: when the cache misses, the first request takes a 60s lock
// in KV and computes; concurrent callers spin-wait for up to 5s, then read
// the now-populated cache. Prevents a cache-stampede on Monday-morning
// dashboard loads from 100 coaches simultaneously triggering 100 live
// computes.
const LOCK_TTL_SECONDS  = 60;
const LOCK_WAIT_MS      = 5_000;
const LOCK_POLL_MS      = 250;

export interface CoachInsights {
  generatedAt:           string;
  fromCache:             boolean;
  totalClients:          number;
  clientsSampled:        number;
  combinedNetWorthCents: number;
  combinedAssetsCents:   number;
  combinedDebtsCents:    number;
  combinedMonthlyIncomeCents:  number;
  combinedMonthlyExpenseCents: number;
  aggregateSavingsRate:        number | null;       // 0..1
  clientsHittingSavingsGoals:  number;
  clientsWithActiveBudget:     number;
  clientsNeedingReauth:        number;
  clientsActiveLast7Days:      number;
  topMerchantsAcrossClients: Array<{ merchant: string; count: number; totalCents: number }>;
  budgetHealthHistogram: { onTrack: number; needsAttention: number; overBudget: number; noData: number };
}

function cacheKey(coachId: string): string {
  const today = new Date().toISOString().slice(0, 10);
  return `coach:insights:${coachId}:${today}`;
}

export async function getCoachInsights(coachId: string, opts: { refresh?: boolean } = {}): Promise<CoachInsights> {
  const env = await getEnvAsync();
  const key     = cacheKey(coachId);
  const lockKey = `${key}:lock`;

  if (!opts.refresh) {
    try {
      const cached = await env.KV_CACHE.get(key);
      if (cached) {
        const parsed = JSON.parse(cached) as CoachInsights;
        return { ...parsed, fromCache: true };
      }
    } catch {
      // KV read failure — fall through to live compute.
    }
  }

  // Single-flight: try to acquire the compute lock. KV has no native
  // set-if-not-exists, so we read-then-set with a short TTL. The window
  // between read and put is small enough that worst-case is two computes
  // (not 100), and the second one just overwrites identical JSON.
  if (!opts.refresh) {
    try {
      const holder = await env.KV_CACHE.get(lockKey);
      if (holder) {
        const deadline = Date.now() + LOCK_WAIT_MS;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, LOCK_POLL_MS));
          const cached = await env.KV_CACHE.get(key);
          if (cached) {
            const parsed = JSON.parse(cached) as CoachInsights;
            return { ...parsed, fromCache: true };
          }
        }
        // Lock holder didn't finish in time — fall through and compute
        // ourselves rather than block the user further.
      } else {
        await env.KV_CACHE.put(lockKey, "1", { expirationTtl: LOCK_TTL_SECONDS });
      }
    } catch {
      // KV failure on lock path — degrade to live compute.
    }
  }

  try {
    const live = await computeCoachInsights(coachId);
    try {
      await env.KV_CACHE.put(key, JSON.stringify(live), { expirationTtl: CACHE_TTL_SECONDS });
    } catch {
      // KV write failure — return live data anyway.
    }
    return live;
  } finally {
    if (!opts.refresh) {
      await env.KV_CACHE.delete(lockKey).catch(() => undefined);
    }
  }
}

async function computeCoachInsights(coachId: string): Promise<CoachInsights> {
  const env = await getEnvAsync();

  // 1. Get all connected client ids (capped). Deterministic ORDER BY so
  //    a Pro coach with > MAX_CLIENT_SAMPLE clients always gets the same
  //    sample between runs — eliminates jitter in the rollup numbers and
  //    makes the "showing X of Y" disclosure meaningful.
  const connections = await env.DB_CORE
    .prepare(
      `SELECT customer_id FROM coach_connections
       WHERE coach_id = ? AND status = 'active'
       ORDER BY COALESCE(accepted_at, created_at) ASC, customer_id ASC
       LIMIT ?`,
    )
    .bind(coachId, MAX_CLIENT_SAMPLE)
    .all<{ customer_id: string }>();
  const clientIds = (connections.results ?? []).map((r) => r.customer_id);

  // Always count distinct connections so the displayed "X clients" is honest
  // about Pro-tier coaches having more than we sampled.
  const totalRow = await env.DB_CORE
    .prepare(
      "SELECT COUNT(*) AS n FROM coach_connections WHERE coach_id = ? AND status = 'active'",
    )
    .bind(coachId)
    .first<{ n: number }>();
  const totalClients = totalRow?.n ?? clientIds.length;

  if (clientIds.length === 0) {
    return {
      generatedAt:           new Date().toISOString(),
      fromCache:             false,
      totalClients,
      clientsSampled:        0,
      combinedNetWorthCents: 0,
      combinedAssetsCents:   0,
      combinedDebtsCents:    0,
      combinedMonthlyIncomeCents:  0,
      combinedMonthlyExpenseCents: 0,
      aggregateSavingsRate:        null,
      clientsHittingSavingsGoals:  0,
      clientsWithActiveBudget:     0,
      clientsNeedingReauth:        0,
      clientsActiveLast7Days:      0,
      topMerchantsAcrossClients:   [],
      budgetHealthHistogram:       { onTrack: 0, needsAttention: 0, overBudget: 0, noData: 0 },
    };
  }

  const placeholders = clientIds.map(() => "?").join(",");
  const now = new Date();
  // Explicitly UTC — transactions are stored as UTC date strings and the
  // worker runtime is always UTC anyway, but the conversion here is the
  // boundary where a future local-time slip would cause an off-by-month
  // bug on the first/last day of a month.
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();

  // Exclude transfers (savings/investment moves, CC payments) from spend and
  // rewards (cashback) from income across all sampled clients, so the
  // aggregate savings rate isn't deflated by money that was saved, not spent.
  // Mirrors the per-user exclusion used by /app/analytics and the weekly score.
  const excludedCategoryIds = await getCashflowExcludedCategoryIdsForUsers(clientIds, env);
  const cashFlowExcl = transferExclusionClause(excludedCategoryIds);

  const [
    accountsAgg,
    cashFlowAgg,
    budgetAmounts,
    clientSpend,
    plaidStatus,
    activeRecent,
    topMerchants,
    goalsAgg,
  ] = await Promise.all([
    // Net worth pieces — split assets vs debts via type classification.
    env.DB_CORE.prepare(
      `SELECT type, subtype, COALESCE(SUM(current_balance_cents),0) AS sum_cents
       FROM accounts
       WHERE user_id IN (${placeholders})
         AND (plaid_item_id IS NULL OR plaid_item_id NOT IN (
           SELECT id FROM plaid_items WHERE user_id IN (${placeholders}) AND status = 'disconnected'
         ))
       GROUP BY type, subtype`,
    ).bind(...clientIds, ...clientIds).all<{ type: string; subtype: string; sum_cents: number }>(),

    // Current month cash flow combined.
    // CROSS-TENANT roster read (user_id IN clientIds). Route via the first
    // client's store — correct under the chosen Postgres path (all co-locate);
    // a per-user D1-shard fallback would need per-client fan-out.
    ledgerForUser(clientIds[0]!, env).prepare(
      `SELECT COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END),0) AS income,
              COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END),0) AS expense
       FROM transactions
       WHERE user_id IN (${placeholders}) AND date >= ?${cashFlowExcl.sql}`,
    ).bind(...clientIds, monthStart, ...cashFlowExcl.binds).first<{ income: number; expense: number }>(),

    // Per-client budget totals for the current month — used by both the
    // histogram (has-budget gate) and the over-budget classification.
    env.DB_CORE.prepare(
      `SELECT user_id, COALESCE(SUM(amount_cents),0) AS budgeted FROM budgets
       WHERE user_id IN (${placeholders}) AND month = ? GROUP BY user_id`,
    ).bind(...clientIds, monthStart).all<{ user_id: string; budgeted: number }>(),

    // Per-client current-month spend (positive = expense direction, matching
    // roster.ts). Uses the same cash-flow ledger and exclusion clause.
    ledgerForUser(clientIds[0]!, env).prepare(
      `SELECT user_id, COALESCE(SUM(amount_cents),0) AS spent FROM transactions
       WHERE user_id IN (${placeholders}) AND date >= ? AND amount_cents > 0${cashFlowExcl.sql}
       GROUP BY user_id`,
    ).bind(...clientIds, monthStart, ...cashFlowExcl.binds).all<{ user_id: string; spent: number }>(),

    env.DB_CORE.prepare(
      `SELECT user_id, status FROM plaid_items WHERE user_id IN (${placeholders})`,
    ).bind(...clientIds).all<{ user_id: string; status: string }>(),

    env.DB_CORE.prepare(
      `SELECT COUNT(*) AS n FROM profiles
       WHERE id IN (${placeholders}) AND last_active_at >= ?`,
    ).bind(...clientIds, sevenDaysAgo).first<{ n: number }>(),

    ledgerForUser(clientIds[0]!, env).prepare(
      `SELECT merchant_name_normalized AS merchant, COUNT(*) AS n,
              COALESCE(SUM(amount_cents),0) AS total
       FROM transactions
       WHERE user_id IN (${placeholders}) AND date >= ? AND amount_cents > 0
         AND merchant_name_normalized IS NOT NULL
       GROUP BY merchant_name_normalized
       ORDER BY total DESC LIMIT 10`,
    ).bind(...clientIds, monthStart).all<{ merchant: string; n: number; total: number }>(),

    // Goal completion = COUNT of distinct user_ids with at least one
    // goal where current >= target.
    env.DB_CORE.prepare(
      // Account-linked goals resolve their live progress from the account
      // balance minus starting balance — current_amount_cents is only the
      // fallback for manually-tracked goals.
      `SELECT COUNT(DISTINCT g.user_id) AS n
       FROM goals g
       LEFT JOIN accounts a ON a.id = g.account_id
       WHERE g.user_id IN (${placeholders})
         AND g.status = 'active'
         AND g.target_amount_cents > 0
         AND (CASE WHEN g.account_id IS NOT NULL AND a.current_balance_cents IS NOT NULL
                   THEN max(0, a.current_balance_cents - COALESCE(g.starting_balance_cents, 0))
                   ELSE g.current_amount_cents END) >= g.target_amount_cents`,
    ).bind(...clientIds).first<{ n: number }>(),
  ]);

  // Accounts roll-up
  let assetsCents = 0;
  let debtsCents  = 0;
  for (const r of accountsAgg.results ?? []) {
    if (isAssetAccount(r.type, r.subtype))  assetsCents += r.sum_cents;
    else if (isLiabilityAccount(r.type))    debtsCents  += Math.abs(r.sum_cents);
  }

  const income  = cashFlowAgg?.income  ?? 0;
  const expense = cashFlowAgg?.expense ?? 0;
  const savingsRate = income > 0 ? Math.max(0, (income - expense) / income) : null;

  const budgetByUser = new Map(
    (budgetAmounts.results ?? []).map((r) => [r.user_id, r.budgeted]),
  );
  const spendByUser = new Map(
    (clientSpend.results ?? []).map((r) => [r.user_id, r.spent]),
  );
  const budgetClientIds = new Set(budgetByUser.keys());
  const reauthIds = new Set(
    (plaidStatus.results ?? []).filter((r) => r.status === "needs_reauth").map((r) => r.user_id),
  );
  const healthyPlaidIds = new Set(
    (plaidStatus.results ?? []).filter((r) => r.status === "active").map((r) => r.user_id),
  );

  // Budget health histogram — derived, no new schema. Mirrors the
  // /coach dashboard derivation (roster.ts: over_budget at spent > budgeted * 1.1)
  // so the rollup and the per-client view tell the same story.
  let onTrack = 0, needsAttention = 0, overBudget = 0, noData = 0;
  for (const id of clientIds) {
    const hasBudget   = budgetClientIds.has(id);
    const plaidActive = healthyPlaidIds.has(id);
    const reauth      = reauthIds.has(id);
    if (reauth || (!hasBudget && plaidActive)) {
      needsAttention++;
    } else if (hasBudget && plaidActive) {
      const budgeted = budgetByUser.get(id) ?? 0;
      const spent    = spendByUser.get(id)  ?? 0;
      if (budgeted > 0 && spent > budgeted * 1.1) overBudget++;
      else                                         onTrack++;
    } else {
      noData++;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    fromCache:   false,
    totalClients,
    clientsSampled:        clientIds.length,
    combinedNetWorthCents: assetsCents - debtsCents,
    combinedAssetsCents:   assetsCents,
    combinedDebtsCents:    debtsCents,
    combinedMonthlyIncomeCents:  income,
    combinedMonthlyExpenseCents: expense,
    aggregateSavingsRate:        savingsRate,
    clientsHittingSavingsGoals:  goalsAgg?.n ?? 0,
    clientsWithActiveBudget:     budgetClientIds.size,
    clientsNeedingReauth:        reauthIds.size,
    clientsActiveLast7Days:      activeRecent?.n ?? 0,
    topMerchantsAcrossClients: (topMerchants.results ?? []).map((r) => ({
      merchant: r.merchant, count: r.n, totalCents: r.total,
    })),
    budgetHealthHistogram: { onTrack, needsAttention, overBudget, noData },
  };
}
