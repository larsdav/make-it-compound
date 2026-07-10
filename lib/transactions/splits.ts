/**
 * Cross-DB split lookup.
 *
 * `transaction_splits` lives in compound-core; the split's date is on its
 * parent row in compound-ledger. To aggregate splits into category totals
 * we need both — so we run two queries: first parent ids in the date
 * range, then the matching splits.
 *
 * Why this exists: when a user splits a transaction (e.g. a $100 Costco
 * trip → $60 Groceries + $40 Household) the parent's `category_id` is
 * nulled. Without joining splits back in, the $100 vanishes from every
 * category aggregation (budget spendByCat, analytics topCategories). The
 * money is real — it just lives in the splits table.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";

export interface SplitRow {
  category_id: string | null;
  amount_cents: number;
  /** Inherited from the parent transaction's date — the user-facing
   *  "when did this happen" anchor for monthly grouping. */
  date:        string;
}

/**
 * Fetch all splits whose parent transaction falls in [dateFrom, dateTo]
 * for any of the given user ids. Bounded by an internal LIMIT — callers
 * doing year-range analytics should chunk by quarter.
 *
 * Returns rows with `amount_cents` always positive (splits use the same
 * sign convention as transactions — positive = outflow). Caller decides
 * whether to net them or filter.
 *
 * `excludeOneOffs` drops shares whose PARENT is flagged as a one-off
 * (`excluded_from_rate = 1`) — budget-judgment surfaces (the budget page)
 * pass true so a one-off split doesn't count against category envelopes;
 * analytics/charts keep the default false (one-offs are real spending there).
 */
export async function loadSplitsInRange(
  env:       CompoundEnv,
  userIds:   string[],
  dateFrom:  string,
  dateTo:    string,
  opts?:     { excludeOneOffs?: boolean },
): Promise<SplitRow[]> {
  if (userIds.length === 0) return [];

  const userPh = userIds.map(() => "?").join(",");

  // Step 1 — parent transaction ids in the date range. Filters to rows
  // that have been split (category_id IS NULL is the marker). The cap
  // matches the budget/analytics query caps so we never blow context
  // on a heavy user.
  // Ledger seam — `userIds` is a household set; route via the first member's
  // store. Correct under the chosen Postgres path (all members co-locate);
  // a per-user D1-shard fallback would need per-member fan-out.
  const oneOffFilter = opts?.excludeOneOffs ? " AND excluded_from_rate = 0" : "";
  const { results: parents } = await ledgerForUser(userIds[0]!, env)
    .prepare(
      `SELECT id, date FROM transactions
       WHERE user_id IN (${userPh})
         AND date >= ? AND date <= ?
         AND category_id IS NULL${oneOffFilter}
       LIMIT 5000`,
    )
    .bind(...userIds, dateFrom, dateTo)
    .all<{ id: string; date: string }>();

  const parentRows = parents ?? [];
  if (parentRows.length === 0) return [];

  const parentById = new Map(parentRows.map((p) => [p.id, p.date]));
  const parentIds  = parentRows.map((p) => p.id);

  // Step 2 — splits keyed on those parent ids.
  // D1's real per-statement bound-parameter cap is ~100 (not SQLite's
  // generic ~999 — that ceiling is for vanilla SQLite; D1 is stricter).
  // Chunk to stay under it, leaving headroom for the userIds bound
  // alongside the parentIds IN-list. In practice the parent count is small
  // (most users split a handful per month) so usually one round-trip.
  const out: SplitRow[] = [];
  const chunkSize = 90 - userIds.length;
  for (let i = 0; i < parentIds.length; i += chunkSize) {
    const chunk = parentIds.slice(i, i + chunkSize);
    const ph    = chunk.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT transaction_id, category_id, amount_cents
         FROM transaction_splits
         WHERE user_id IN (${userPh}) AND transaction_id IN (${ph})`,
      )
      .bind(...userIds, ...chunk)
      .all<{ transaction_id: string; category_id: string | null; amount_cents: number }>();
    for (const r of results ?? []) {
      const date = parentById.get(r.transaction_id);
      if (!date) continue;
      out.push({ category_id: r.category_id, amount_cents: r.amount_cents, date });
    }
  }
  return out;
}
