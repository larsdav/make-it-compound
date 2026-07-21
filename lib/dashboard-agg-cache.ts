/**
 * KV-cached dashboard ledger aggregates.
 *
 * The dashboard ([app/(app)/app/page.tsx]) issues two of its heaviest queries
 * against the LEDGER db on every render:
 *
 *   • cashflowAgg — 6-month income/expense grouped by month (the cash-flow
 *     trend chart). Five of the six month buckets are CLOSED and immutable;
 *     only the current month moves.
 *   • prevAgg     — the 3 PRIOR whole months' spend grouped by category×month
 *     (drives the budget-suggestion / spend-comparison). Every bucket is a
 *     closed month → fully immutable barring a backdated edit or an old-txn
 *     recategorization.
 *
 * Both are recomputed from scratch on every load today. Since the worker is
 * CPU-bound (wall≈cpu) and `compound-ledger.transactions` is the one
 * unbounded grower (see docs/scale-roadmap.md), caching these removes the
 * single biggest avoidable ledger scan from the hottest authenticated page.
 *
 * Design (mirrors lib/recurring.ts):
 *   - Household-scoped, month-keyed KV key. Two members share one slot; a new
 *     month rolls to a fresh key automatically.
 *   - TTL is the backstop for the live-month bar of the cashflow chart (the
 *     only mutable part — the chart tolerates a few hours of staleness on its
 *     newest bar; prevAgg is closed-months-only and immutable).
 *   - Explicit bust on every transaction write via invalidateRecurringCaches()
 *     in lib/recurring.ts, which now also drops these keys — so a manual
 *     recategorization, a backdated manual entry, a split, or a sync that
 *     landed new/changed spend refreshes the dashboard on the next render
 *     rather than waiting out the TTL.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import {
  getHouseholdReadScope,
  householdScopeSql,
  type HouseholdReadScope,
} from "@/lib/household";
import { transferExclusionClause } from "@/lib/categories/system";
import { logger } from "@/lib/log";

const log = logger.child({ module: "dashboard-agg-cache" });

// 6h backstop. The live-month bar of the cashflow chart is the only mutable
// part; explicit busts on transaction writes (invalidateRecurringCaches) give
// immediacy, and this TTL caps how stale that one bar can get if a bust is
// ever missed. prevAgg is closed-months-only, so the TTL never matters for it.
const TTL_SECONDS = 6 * 60 * 60;

export interface CashflowBucket { month: string; income: number; expense: number }
export interface PrevAggBucket  { category_id: string | null; month: string; spent: number }
export interface ChannelBucket  { payment_channel: string | null; amount: number }

function monthKey(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Scope prefix shared with recurring caches' invalidation (hh:<id> | <userId>). */
function scopeDiscriminator(scope: HouseholdReadScope): string {
  return scope.householdId ? `hh:${scope.householdId}` : scope.userIds[0]!;
}

function cashflowKey(scope: HouseholdReadScope): string {
  return `dash-cf:${scopeDiscriminator(scope)}:${monthKey()}`;
}

function prevAggKey(scope: HouseholdReadScope): string {
  return `dash-prevagg:${scopeDiscriminator(scope)}:${monthKey()}`;
}

function channelKey(scope: HouseholdReadScope): string {
  return `dash-channel:${scopeDiscriminator(scope)}:${monthKey()}`;
}

/**
 * Read-through cache of the 6-month cash-flow aggregate (income/expense by
 * month), transfer-excluded. `sinceDate` is the inclusive lower bound
 * (YYYY-MM-DD) — the caller computes it the same way page.tsx always has.
 */
export async function getDashboardCashflowAgg(
  userId:      string,
  env:         CompoundEnv,
  scope:       HouseholdReadScope,
  transferIds: string[],
  sinceDate:   string,
): Promise<CashflowBucket[]> {
  const key = cashflowKey(scope);
  const cached = await env.KV_CACHE.get(key).catch(() => null);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as CashflowBucket[];
      log.debug("dash_cashflow_cache_hit", { userId, count: parsed.length });
      return parsed;
    } catch { /* recompute */ }
  }
  log.debug("dash_cashflow_cache_miss", { userId });

  const xSc   = transferExclusionClause(transferIds);
  const cashSc = householdScopeSql(scope, "user_id");
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT substr(date,1,7) AS month,
              COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income,
              COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END), 0) AS expense
       FROM transactions
       WHERE ${cashSc.whereClause} AND date >= ?${xSc.sql}
       GROUP BY substr(date,1,7)`,
    )
    .bind(...cashSc.binds, sinceDate, ...xSc.binds)
    .all<CashflowBucket>();

  const list = results ?? [];
  await env.KV_CACHE.put(key, JSON.stringify(list), { expirationTtl: TTL_SECONDS }).catch(() => undefined);
  return list;
}

/**
 * Read-through cache of the prior-3-months spend aggregate (category×month),
 * transfer-excluded, positive amounts only. `fromDate` inclusive, `toDate`
 * exclusive (= this month's start) — every bucket is a closed month.
 */
export async function getDashboardPrevAgg(
  userId:      string,
  env:         CompoundEnv,
  scope:       HouseholdReadScope,
  transferIds: string[],
  fromDate:    string,
  toDate:      string,
): Promise<PrevAggBucket[]> {
  const key = prevAggKey(scope);
  const cached = await env.KV_CACHE.get(key).catch(() => null);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as PrevAggBucket[];
      log.debug("dash_prevagg_cache_hit", { userId, count: parsed.length });
      return parsed;
    } catch { /* recompute */ }
  }
  log.debug("dash_prevagg_cache_miss", { userId });

  const xSc    = transferExclusionClause(transferIds);
  const prevSc = householdScopeSql(scope, "user_id");
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT category_id,
              substr(date,1,7) AS month,
              SUM(amount_cents) AS spent
       FROM transactions
       WHERE ${prevSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id, substr(date,1,7)`,
    )
    .bind(...prevSc.binds, fromDate, toDate, ...xSc.binds)
    .all<PrevAggBucket>();

  const list = results ?? [];
  await env.KV_CACHE.put(key, JSON.stringify(list), { expirationTtl: TTL_SECONDS }).catch(() => undefined);
  return list;
}

/**
 * Read-through cache of the CURRENT month's spend grouped by Plaid
 * `payment_channel` ('in store' | 'online' | 'other' | null — pre-0140 rows
 * and manual entries), transfer-excluded, positive amounts only. Powers the
 * dashboard's online-vs-in-store breakdown. `sinceDate` is the inclusive
 * lower bound (YYYY-MM-DD), same convention as getDashboardCashflowAgg.
 */
export async function getDashboardChannelAgg(
  userId:      string,
  env:         CompoundEnv,
  scope:       HouseholdReadScope,
  transferIds: string[],
  sinceDate:   string,
): Promise<ChannelBucket[]> {
  const key = channelKey(scope);
  const cached = await env.KV_CACHE.get(key).catch(() => null);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as ChannelBucket[];
      log.debug("dash_channel_cache_hit", { userId, count: parsed.length });
      return parsed;
    } catch { /* recompute */ }
  }
  log.debug("dash_channel_cache_miss", { userId });

  const xSc  = transferExclusionClause(transferIds);
  const chSc = householdScopeSql(scope, "user_id");
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT payment_channel,
              COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS amount
       FROM transactions
       WHERE ${chSc.whereClause} AND date >= ?${xSc.sql}
       GROUP BY payment_channel`,
    )
    .bind(...chSc.binds, sinceDate, ...xSc.binds)
    .all<ChannelBucket>();

  const list = results ?? [];
  await env.KV_CACHE.put(key, JSON.stringify(list), { expirationTtl: TTL_SECONDS }).catch(() => undefined);
  return list;
}

/**
 * Drop both dashboard-aggregate keys for the user's scope. Called from
 * invalidateRecurringCaches() (lib/recurring.ts) so every transaction-write
 * path that already busts the recurring caches busts these too — one contract,
 * one call site set. Cheap; KV deletes are fire-and-forget.
 *
 * Covers the current month's keys only — older months age out at the TTL, and
 * a closed month can only change via a backdated edit (which mutates the
 * current-month key's scope and is busted here on the same write).
 *
 * Accepts an optional pre-resolved `scope` so a caller that already resolved
 * one (invalidateRecurringCaches resolves it once and fans it out to this,
 * invalidateWealthBuildingCaches, and its own scopeKey() calls) skips a
 * redundant getHouseholdReadScope round trip. Omitted → resolves its own,
 * exactly as before — every other caller is unaffected.
 */
export async function invalidateDashboardAggCaches(
  userId: string,
  env:    CompoundEnv,
  scope?: HouseholdReadScope,
): Promise<void> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));
  await Promise.all([
    env.KV_CACHE.delete(cashflowKey(useScope)).catch(() => undefined),
    env.KV_CACHE.delete(prevAggKey(useScope)).catch(() => undefined),
    env.KV_CACHE.delete(channelKey(useScope)).catch(() => undefined),
  ]);
  log.info("dash_agg_cache_invalidated", { userId });
}
