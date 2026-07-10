/**
 * System categories — auto-created per user, used by sync-time detectors
 * to bucket transfers and interest charges cleanly.
 *
 *   • "Credit card payment" (kind = 'transfer') — outflow from depository
 *     to a credit card the user owns. Excluded from spending totals so the
 *     original card purchases (already categorized) aren't double-counted.
 *   • "Interest paid"      (kind = 'interest') — bank-issued interest /
 *     finance charge line items. Surfaced on /app/interest as the "you
 *     paid $X this year" rollup; still counts toward spending because it
 *     IS money out of the household.
 *   • "Card reward"        (kind = 'reward')   — credit-card statement
 *     credits / cashback. Shows as a negative-amount row on the card
 *     account; left out of income totals because it's a liability
 *     reduction, not earned income. Net worth math handles it via the
 *     account balance, not the transaction sum.
 *
 * Idempotent: safe to call on every sync. Returns the resolved category IDs
 * so the detector can stamp `transactions.category_id` directly.
 */

import { cache } from "react";
import type { CompoundEnv } from "@/lib/db/env";
import type { D1PreparedStatement } from "@cloudflare/workers-types";

export const SYSTEM_CATEGORY_NAMES = {
  ccPayment:       "Credit card payment",
  accountTransfer: "Account transfer",
  interest:        "Interest paid",
  reward:          "Card reward",
} as const;

export interface SystemCategoryIds {
  ccPaymentId:       string;
  accountTransferId: string;
  interestId:        string;
  rewardId:          string;
}

type SystemCategoryKind = "transfer" | "interest" | "reward";

interface SystemCategorySpec {
  name:  string;
  kind:  SystemCategoryKind;
  icon:  string;
  color: string;
}

const SYSTEM_CATEGORY_SPECS: SystemCategorySpec[] = [
  { name: SYSTEM_CATEGORY_NAMES.ccPayment,       kind: "transfer", icon: "💳", color: "#A8B5AF" },
  { name: SYSTEM_CATEGORY_NAMES.accountTransfer, kind: "transfer", icon: "🔁", color: "#637A6F" },
  { name: SYSTEM_CATEGORY_NAMES.interest,        kind: "interest", icon: "📈", color: "#F43F5E" },
  { name: SYSTEM_CATEGORY_NAMES.reward,          kind: "reward",   icon: "🎁", color: "#1C8A64" },
];

/**
 * IDs of categories that should be excluded from spending aggregations
 * (today: anything kind = 'transfer'). Cached per-request only — call it
 * once at the top of an aggregation path.
 */
// React.cache so the page top and the recurring/aggregation paths that each
// call this within one render share a single D1 read. Transparent
// pass-through outside a request scope (cron, queue consumer).
export const getTransferCategoryIds = cache(async function getTransferCategoryIds(
  userId: string,
  env:    CompoundEnv,
): Promise<string[]> {
  const { results } = await env.DB_CORE
    .prepare("SELECT id FROM categories WHERE user_id = ? AND kind = 'transfer' LIMIT 50")
    .bind(userId)
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id);
});

/**
 * Build a `AND category_id NOT IN (...)` snippet plus matching bind values
 * for a transactions query. Returns empty strings + array when there are no
 * transfer categories so the caller's prepared statement is still valid.
 */
export function transferExclusionClause(
  ids: string[],
): { sql: string; binds: string[] } {
  if (ids.length === 0) return { sql: "", binds: [] };
  const ph = ids.map(() => "?").join(",");
  return { sql: ` AND (category_id IS NULL OR category_id NOT IN (${ph}))`, binds: ids };
}

/**
 * Budget-judgment variant of `transferExclusionClause`: additionally drops
 * user-flagged one-offs (`transactions.excluded_from_rate = 1`, the "mark as
 * one-off" toggle — migration 0067). Every budget-method spend aggregation,
 * the budget page's envelope math, GET /api/budget, and the threshold-alert
 * detector use THIS clause so a one-off never counts against a
 * category/envelope/bucket target. Cash-flow charts, analytics, and income
 * aggregations keep using `transferExclusionClause` — one-offs are real
 * spending in the charts; only target-vs-actual surfaces ignore them.
 * (The savings rate applies its own `excluded_from_rate = 0` filter — see
 * lib/savings/rate.ts.)
 */
export function budgetSpendExclusionClause(
  ids: string[],
): { sql: string; binds: string[] } {
  const transfer = transferExclusionClause(ids);
  return { sql: `${transfer.sql} AND excluded_from_rate = 0`, binds: transfer.binds };
}

/**
 * React.cache()-memoized implementation, keyed on a SORTED, joined string of
 * user ids rather than the array itself. React.cache() keys by argument
 * IDENTITY: an array argument would defeat it outright, because nearly every
 * call site of the exported wrapper below builds `userIds` fresh (a roster
 * expansion, a `[userId]` literal, a client-id list) — those never share a
 * reference across two calls, so a naive `cache(getCashflowExcluded...)` wrap
 * would silently never hit. Joining to a string makes the memoization key by
 * VALUE instead: any two calls for the same set of users hit, regardless of
 * array identity. Sorting first makes id ORDER irrelevant to the key, matching
 * this function's actual semantics (a union over the listed users — order
 * carries no meaning, same as before this wrap: the underlying query is an
 * unordered SQL IN-list either way).
 *
 * This is what pays off on the recurring-cache-miss path: computeRecurring /
 * computeAllRecurring / computeRecurringIncome (lib/recurring.ts) each
 * independently resolve the same (React.cache-wrapped) household scope and
 * then fetch the identical transfer+reward exclusion list within one
 * render — previously three full D1 round trips for one answer.
 *
 * Safe outside a request scope too (cron, queue consumer): mirrors the
 * already-cache()-wrapped sibling getTransferCategoryIds below, which
 * lib/coach/session-brief.ts's buildSessionBrief calls unconditionally —
 * including from the consumer worker's hourly meeting-cadence cron
 * (src/workers/cron/meeting-cadence.ts runMeetingCadenceCron, wired outside
 * any Next.js request scope). React.cache is a transparent pass-through
 * there — it just computes fresh every call, exactly like an unwrapped
 * function; no cross-request or cross-user leak risk (see getHouseholdReadScope's
 * doc comment in lib/household.ts for the same contract on the sibling this
 * mirrors).
 */
const getCashflowExcludedCategoryIdsForUsersCached = cache(
  async function getCashflowExcludedCategoryIdsForUsersCached(
    idsKey: string,
    env:    CompoundEnv,
  ): Promise<string[]> {
    const userIds = idsKey.split(",");
    // Chunk the IN-list to stay under D1's 100 bound-parameter limit. Coach-roster
    // callers chunk at 10 today, but this guards a future caller that passes the
    // full client list (30–50+) — without it the query throws at runtime.
    const CHUNK = 90;
    const ids: string[] = [];
    for (let i = 0; i < userIds.length; i += CHUNK) {
      const chunk = userIds.slice(i, i + CHUNK);
      const ph = chunk.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(`SELECT id FROM categories WHERE user_id IN (${ph}) AND kind IN ('transfer','reward')`)
        .bind(...chunk)
        .all<{ id: string }>();
      for (const r of results ?? []) ids.push(r.id);
    }
    return ids;
  },
);

/**
 * Cross-user version for aggregate cash-flow queries (e.g. coach insights),
 * where a single query sums income + expense across many clients. Returns the
 * union of every listed user's `transfer` (exclude from spend) and `reward`
 * (exclude from income) category IDs — both must be removed from a combined
 * income/expense aggregation so transfers don't read as spending and cashback
 * doesn't read as income. IDs are globally unique per category row, so a
 * single `NOT IN (...)` over the union is correct.
 */
export async function getCashflowExcludedCategoryIdsForUsers(
  userIds: string[],
  env:     CompoundEnv,
): Promise<string[]> {
  if (userIds.length === 0) return [];
  return getCashflowExcludedCategoryIdsForUsersCached([...userIds].sort().join(","), env);
}

/**
 * The CANONICAL way to build a transfer/reward exclusion clause for a
 * HOUSEHOLD-scoped (or any multi-user) aggregation: resolves the union of every
 * listed user's excluded category ids, then the `transferExclusionClause`, in
 * one call. Use this wherever a `WHERE user_id IN (scope.userIds)` spend/income
 * sum needs the exclusion — pairing such a sum with the single-user
 * `getTransferCategoryIds(userId)` is the 2026-06-28 household double-count bug
 * (the other member's transfers/cashback leak into the total). Pass
 * `scope.userIds` (consumer) or the client/household id list (coach).
 */
export async function cashflowExclusionClauseForUsers(
  userIds: string[],
  env:     CompoundEnv,
): Promise<{ sql: string; binds: string[] }> {
  return transferExclusionClause(await getCashflowExcludedCategoryIdsForUsers(userIds, env));
}

/**
 * Budget-JUDGMENT variant of cashflowExclusionClauseForUsers: additionally
 * drops user-flagged one-offs (`excluded_from_rate = 1`). Use for every
 * household-scoped budget-method spend aggregation / envelope math / threshold
 * alert — the multi-user mirror of `budgetSpendExclusionClause`.
 */
export async function budgetSpendExclusionClauseForUsers(
  userIds: string[],
  env:     CompoundEnv,
): Promise<{ sql: string; binds: string[] }> {
  return budgetSpendExclusionClause(await getCashflowExcludedCategoryIdsForUsers(userIds, env));
}

export async function ensureSystemCategories(
  userId: string,
  env:    CompoundEnv,
): Promise<SystemCategoryIds> {
  // One SELECT for all four names instead of four findOrCreate round-trips.
  // Steady state (categories already exist with the right kind) costs a
  // single read and zero writes — this runs on every Plaid sync's
  // upsertTransactions, so the old 4×(SELECT + always-firing no-op UPDATE)
  // pattern was ~8 D1 round-trips per call on the hot path.
  const namePh = SYSTEM_CATEGORY_SPECS.map(() => "?").join(",");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT id, name, kind FROM categories
       WHERE user_id = ? AND name IN (${namePh})`,
    )
    .bind(userId, ...SYSTEM_CATEGORY_SPECS.map((s) => s.name))
    .all<{ id: string; name: string; kind: string }>();
  const existingByName = new Map((results ?? []).map((r) => [r.name, r]));

  const idByName = new Map<string, string>();
  const writes: D1PreparedStatement[] = [];
  for (const spec of SYSTEM_CATEGORY_SPECS) {
    const existing = existingByName.get(spec.name);
    if (existing) {
      idByName.set(spec.name, existing.id);
      // Backfill `kind` only when a pre-migration row diverges — no
      // unconditional write on the common path.
      if (existing.kind !== spec.kind) {
        writes.push(
          env.DB_CORE
            .prepare("UPDATE categories SET kind = ? WHERE id = ?")
            .bind(spec.kind, existing.id),
        );
      }
      continue;
    }
    const id = crypto.randomUUID();
    idByName.set(spec.name, id);
    writes.push(
      env.DB_CORE
        .prepare(
          `INSERT INTO categories (id, user_id, name, icon, color, kind, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, 999)`,
        )
        .bind(id, userId, spec.name, spec.icon, spec.color, spec.kind),
    );
  }
  if (writes.length > 0) {
    await env.DB_CORE.batch(writes);
    // Category-cache invalidation contract (CLAUDE.md): any category
    // create/update must bust the per-user KV list, or the new system
    // categories stay invisible to pickers/resolvers for up to the 1h TTL
    // (a fresh user's first sync would render "Account transfer" rows as
    // "Uncategorized"). Steady state (no writes) skips this entirely.
    // Dynamic import: categories-cache pulls the wealth-building rollup,
    // which must not join this module's (sync hot path) static graph.
    const { invalidateCategoriesForUser } = await import("@/lib/categories-cache");
    await invalidateCategoriesForUser(userId, env);
  }

  return {
    ccPaymentId:       idByName.get(SYSTEM_CATEGORY_NAMES.ccPayment)!,
    accountTransferId: idByName.get(SYSTEM_CATEGORY_NAMES.accountTransfer)!,
    interestId:        idByName.get(SYSTEM_CATEGORY_NAMES.interest)!,
    rewardId:          idByName.get(SYSTEM_CATEGORY_NAMES.reward)!,
  };
}

/**
 * IDs of categories that should be excluded from INCOME aggregations
 * (today: kind='reward'). Credit-card cashback / statement credits look
 * like income on the card account but they're a liability reduction, not
 * a household income event — counting them inflates "money in this month".
 */
export async function getRewardCategoryIds(
  userId: string,
  env:    CompoundEnv,
): Promise<string[]> {
  const { results } = await env.DB_CORE
    .prepare("SELECT id FROM categories WHERE user_id = ? AND kind = 'reward' LIMIT 50")
    .bind(userId)
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id);
}

/**
 * Household variant of `getRewardCategoryIds`: the union of every listed
 * user's `reward` category IDs. A household partner viewing the shared budget
 * sums INCOME across all members (`user_id IN (...)`), so the reward-exclusion
 * set must span all members too — a viewer-only list lets the OTHER member's
 * cashback / statement credits read as household income (the 2026-06-28
 * budget-page bug, the income-side parallel of the transfer-exclusion bug that
 * `getCashflowExcludedCategoryIdsForUsers` fixes). IDs are globally unique per
 * category row, so a single set over the union is correct. Chunked under D1's
 * 100-bound-parameter limit, mirroring the cashflow-exclusion helper.
 */
export async function getRewardCategoryIdsForUsers(
  userIds: string[],
  env:     CompoundEnv,
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const CHUNK = 90;
  const ids: string[] = [];
  for (let i = 0; i < userIds.length; i += CHUNK) {
    const chunk = userIds.slice(i, i + CHUNK);
    const ph = chunk.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(`SELECT id FROM categories WHERE user_id IN (${ph}) AND kind = 'reward'`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const r of results ?? []) ids.push(r.id);
  }
  return ids;
}
