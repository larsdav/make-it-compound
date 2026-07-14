/**
 * POST /api/app/transactions/search — semantic ("smart") transaction search.
 *
 * Body: { query: string, limit?: number }
 *
 * Smart pipeline (2026-07-14, lib/search/transactions-smart.ts): the query is
 * parsed into structured constraints (dates/amounts/direction — deterministic
 * always, AI upgrade unless opted out), the exact constraints run as SQL
 * against the ledger, the fuzzy remainder runs through Vectorize scoped to
 * the caller's resolved budget method (with the unfiltered fallback for
 * unmapped rows), the semantic leg is post-filtered by the constraints, and
 * the merged set is reranked. Hits are hydrated from compound-ledger in
 * pipeline order and carry the method bucket/category for the result pill;
 * the response's optional `intent` echoes what was understood.
 * Contract: specs/ai-features.md (Gap 9 + §Smart transaction search).
 *
 * User isolation: the search helper rejects empty userId and Vectorize
 * filters by metadata.userId — the authenticated session id is used, never
 * request input.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { smartTransactionSearch } from "@/lib/search/transactions-smart";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { ledgerForUser } from "@/lib/db/ledger";
import { decryptAccountMask } from "@/lib/encryption";
import { rateLimit } from "@/lib/rate-limit";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { unauthorized, badRequest, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { TransactionSearchResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.transactions.search" });

const bodySchema = z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(20),
  /** Deterministic-only fast path (skips LLM parse + rerank) — clients race
   *  fast+full and swap in the full result. */
  fast: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Per-user rate limit — each search costs an embedding inference plus
  // Vectorize queries. 30/min is generous for a real user.
  const rl = rateLimit(`txn-search:${user.id}`, 30, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { query, limit, fast } = parsed.data;

  const env = await getEnvAsync();
  try {
    // Search across the whole household — the Vectorize $in filter still
    // enforces isolation at the index level. Method scoping uses the
    // CALLER's resolved method (methods are per-user).
    const [scope, method] = await Promise.all([
      getHouseholdReadScope(user.id, env),
      resolveClientBudgetMethod(env, user.id),
    ]);

    const { intent, hits } = await smartTransactionSearch(env, {
      query,
      userIds: scope.userIds,
      ledgerUserId: user.id,
      optOutUserId: user.id,
      method,
      limit,
      fast,
    });
    const intentWire = {
      semanticText:   intent.semanticText,
      dateFrom:       intent.dateFrom,
      dateTo:         intent.dateTo,
      amountMinCents: intent.amountMinCents,
      amountMaxCents: intent.amountMaxCents,
      direction:      intent.direction,
      source:         intent.source,
    };
    if (hits.length === 0) {
      return NextResponse.json({ query, method, transactions: [], intent: intentWire } satisfies TransactionSearchResponse);
    }

    // Hydrate full rows from the ledger (vector ids are transactions.id).
    // Household reads route through the caller's store (single ledger today;
    // the cross-tenant note in lib/db/ledger.ts applies).
    const ids = hits.map((h) => h.transactionId);
    const placeholders = ids.map(() => "?").join(",");
    const txnScope = householdScopeSql(scope, "user_id");
    const { results } = await ledgerForUser(user.id, env)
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

    // Category + account display data from compound-core.
    const catIds = [...new Set((results ?? []).map((r) => r.category_id).filter((x): x is string => !!x))];
    const accIds = [...new Set((results ?? []).map((r) => r.account_id))];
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
    const body: TransactionSearchResponse = {
      query,
      method,
      transactions: hits.flatMap((h) => {
        const r = byId.get(h.transactionId);
        if (!r) return []; // stale vector (row archived/deleted) — skip
        const cat = r.category_id ? catMap.get(r.category_id) ?? null : null;
        const acc = accMap.get(r.account_id) ?? null;
        return [{
          id:           r.id,
          date:         r.date,
          name:         r.name,
          merchantName: r.merchant_name,
          amountCents:  r.amount_cents,
          pending:      r.pending === 1,
          notes:        r.notes,
          category:     cat ? { name: cat.name, icon: cat.icon, color: cat.color } : null,
          account:      acc ? { name: acc.name, mask: acc.mask ? decryptAccountMask(acc.mask) : null } : null,
          score:            h.score,
          budgetMethod:     h.budgetMethod,
          bucketOrCategory: h.bucketOrCategory,
          source:           h.source,
        }];
      }),
      intent: intentWire,
    };
    return NextResponse.json(body);
  } catch (err) {
    log.error("search_failed", { userId: user.id, err });
    return serverError("Search is temporarily unavailable.");
  }
}
