/**
 * "Apply rules to uncategorized" — the shared engine behind the web Server
 * Action (app/(app)/_actions/categories.ts) and the REST mirror
 * POST /api/category-rules/apply (mobile parity).
 *
 * Uses the SAME shared matchRule logic that Plaid sync uses (entity-keyed
 * passes first, then pattern-keyed). A previous implementation was a
 * divergent fork that ignored pattern_normalized, ignored amount_cents, and
 * used 'startsWith' as the match-type literal — none of which matched what
 * sync writes, so "Apply rules" got fundamentally different results from a
 * sync. Single source of truth: keep BOTH surfaces on this one function.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { loadRulesForScope, matchRule } from "@/lib/categories/match-rule";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";

/**
 * Run every rule over the caller's (household-scoped) uncategorized
 * transactions and write the matches. Busts the txn-derived caches when
 * anything changed. Returns the number of transactions categorized.
 */
export async function applyCategorizationRulesForUser(
  userId: string,
  env: CompoundEnv,
): Promise<{ applied: number }> {
  const ledger = openWriteSession(ledgerForUser(userId, env));

  const { householdId } = await getHouseholdKey(userId, env);
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  // Read-only call — use the raw binding (not the session) so external
  // helpers that expect D1Database receive the correct type.
  const rules = await loadRulesForScope(env.DB_CORE, userId, householdId);

  // Bounded scan: newest-first with a hard cap so a years-deep uncategorized
  // backlog can't pull an unbounded row set into memory in one request
  // (same 2000-row convention as the transfer-pairing candidate scans).
  // Older rows are picked up by re-running "Apply rules" — each pass
  // categorizes matches, shrinking the NULL set.
  const uncatRes = await ledger
    .prepare(
      `SELECT id, name, merchant_name, amount_cents,
              merchant_entity_id, counterparty_entity_id
       FROM transactions
       WHERE ${sc.whereClause} AND category_id IS NULL
       ORDER BY date DESC, id DESC
       LIMIT 2000`,
    )
    .bind(...sc.binds)
    .all<{
      id: string; name: string; merchant_name: string | null; amount_cents: number;
      merchant_entity_id: string | null; counterparty_entity_id: string | null;
    }>();

  const uncategorized = uncatRes.results ?? [];

  if (!rules.length || !uncategorized.length) return { applied: 0 };

  const updates: { id: string; category_id: string }[] = [];
  for (const txn of uncategorized) {
    const hit = matchRule(
      {
        rawMerchant:          txn.merchant_name ?? txn.name ?? "",
        amountCents:          txn.amount_cents,
        entityId:             txn.merchant_entity_id,
        counterpartyEntityId: txn.counterparty_entity_id,
      },
      rules,
    );
    if (hit) updates.push({ id: txn.id, category_id: hit.categoryId });
  }

  // Batch updates: one UPDATE per distinct category, scoped to the
  // household so a member's "apply rules" run can update shared rows.
  const byCat = new Map<string, string[]>();
  for (const u of updates) {
    const ids = byCat.get(u.category_id) ?? [];
    ids.push(u.id);
    byCat.set(u.category_id, ids);
  }
  // D1 caps bound params at 100 — chunk the IN(...) list so a large
  // uncategorized backlog can't blow the statement (leave headroom for the
  // category id + scope binds).
  const CHUNK = 90 - sc.binds.length;
  for (const [category_id, ids] of byCat) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const ph = chunk.map(() => "?").join(",");
      await ledger
        .prepare(
          `UPDATE transactions SET category_id = ?, ai_confidence = 'high', category_source = 'user'
           WHERE id IN (${ph}) AND ${sc.whereClause}`,
        )
        .bind(category_id, ...chunk, ...sc.binds)
        .run();
    }
  }

  if (updates.length > 0) {
    await invalidateRecurringCaches(userId, env);
    await flushBookmark(ledger);
  }
  return { applied: updates.length };
}
