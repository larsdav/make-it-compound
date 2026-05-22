/**
 * POST /api/app/transactions/search
 *
 * Body: { query: string, limit?: number }
 *
 * Semantic search over the caller's transactions via Vectorize, then
 * hydration from compound-ledger so the UI gets full rows in the
 * Vectorize ranking order.
 *
 * User isolation: the search helper rejects empty userId and Vectorize
 * filters by metadata.userId — a forged userId in the body wouldn't help
 * because we use the authenticated session id, not request input.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { searchTransactions } from "@/lib/ai/transaction-search";
import { decryptAccountMask } from "@/lib/encryption";
import { rateLimit } from "@/lib/rate-limit";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

const BodySchema = z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(20),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Per-user rate limit — Vectorize queries cost AI inference + bandwidth.
  // 30/min is generous for a real user (typing-debounce ~300ms = ~3/s peak).
  const rl = rateLimit(`txn-search:${user.id}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
    });
  }

  const body = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) {
    return NextResponse.json({ error: "invalid_request", issues: body.error.issues }, { status: 400 });
  }
  const { query, limit } = body.data;
  const env = await getEnvAsync();

  // Search across the whole household — Vectorize $in filter still
  // enforces isolation at the index level (no other household's rows
  // can match).
  const scope = await getHouseholdReadScope(user.id, env);
  let hits;
  try {
    hits = await searchTransactions(query, scope.userIds, env, limit);
  } catch (err) {
    console.error("[transactions/search] vectorize failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "search_failed" }, { status: 500 });
  }

  if (hits.length === 0) {
    return NextResponse.json({ transactions: [], query });
  }

  // Hydrate from DB_LEDGER. Note: the Vectorize id is the transactions.id.
  const ids = hits.map((h) => h.transactionId);
  const placeholders = ids.map(() => "?").join(",");
  const txnScope = householdScopeSql(scope, "user_id");
  const { results } = await env.DB_LEDGER
    .prepare(
      `SELECT id, date, name, merchant_name, amount_cents, pending, notes,
              category_id, account_id
       FROM transactions
       WHERE id IN (${placeholders}) AND ${txnScope.whereClause}`,
    )
    .bind(...ids, ...txnScope.binds)
    .all<{
      id: string;
      date: string;
      name: string;
      merchant_name: string | null;
      amount_cents: number;
      pending: number;
      notes: string | null;
      category_id: string | null;
      account_id: string;
    }>();

  // Hydrate category + account names from DB_CORE.
  const catIds = Array.from(new Set((results ?? []).map((r) => r.category_id).filter((x): x is string => !!x)));
  const accIds = Array.from(new Set((results ?? []).map((r) => r.account_id)));
  const catMap = new Map<string, { name: string; icon: string; color: string }>();
  const accMap = new Map<string, { name: string; mask: string | null }>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const r = await env.DB_CORE
      .prepare(`SELECT id, name, icon, color FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string; icon: string; color: string }>();
    for (const c of r.results ?? []) catMap.set(c.id, c);
  }
  if (accIds.length > 0) {
    const ph = accIds.map(() => "?").join(",");
    const r = await env.DB_CORE
      .prepare(`SELECT id, name, mask FROM accounts WHERE id IN (${ph})`)
      .bind(...accIds)
      .all<{ id: string; name: string; mask: string | null }>();
    for (const a of r.results ?? []) accMap.set(a.id, a);
  }

  const byId = new Map((results ?? []).map((r) => [r.id, r]));
  const transactions = hits.flatMap((h) => {
    const r = byId.get(h.transactionId);
    if (!r) return [];
    const cat = r.category_id ? catMap.get(r.category_id) ?? null : null;
    const acc = accMap.get(r.account_id) ?? null;
    return [{
      id: r.id,
      date: r.date,
      name: r.name,
      merchant_name: r.merchant_name,
      amount_cents: r.amount_cents,
      pending: r.pending === 1,
      notes: r.notes,
      categories: cat ? { name: cat.name, icon: cat.icon, color: cat.color } : null,
      accounts: acc ? { name: acc.name, mask: acc.mask ? decryptAccountMask(acc.mask) : null } : null,
      _score: h.score,
    }];
  });

  return NextResponse.json({ transactions, query });
}
