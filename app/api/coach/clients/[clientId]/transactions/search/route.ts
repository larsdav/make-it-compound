/**
 * POST /api/coach/clients/[clientId]/transactions/search
 *
 * Read-only coach smart search over ONE client's transactions — the coach
 * counterpart of POST /api/app/transactions/search, same 2026-07-14 pipeline
 * (intent parse → exact SQL leg + Vectorize leg → post-filter → rerank).
 * Scoped to the CLIENT's resolved budget method (a zero-based client's
 * "dining overspend" surfaces their categories, not another method's
 * buckets), with the same unmapped-row fallback. The AI legs (intent
 * upgrade + rerank) gate on the CLIENT's ai_opt_out — the client's data is
 * what reaches the models. Contract: specs/ai-features.md (Gap 9 + §Smart
 * transaction search).
 *
 * Gate: real active coach connection only (admin bypass refused, matching
 * the other mobile coach mirrors). Access is logged to coach_access_log.
 * Isolation: the Vectorize filter is the CLIENT id from the verified
 * connection — never request input.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { smartTransactionSearch } from "@/lib/search/transactions-smart";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { ledgerForUser } from "@/lib/db/ledger";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { rateLimit } from "@/lib/rate-limit";
import { unauthorized, notFound, badRequest, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { TransactionSearchResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.client-transactions-search" });

const bodySchema = z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(20),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  const rl = rateLimit(`txn-search:${user.id}`, 30, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { query, limit } = parsed.data;

  const env = await getEnvAsync();
  try {
    // Scope to the CLIENT's resolved method — coaches review clients across
    // methodologies and each search must speak the client's vocabulary.
    const method = await resolveClientBudgetMethod(env, clientId);
    const { intent, hits } = await smartTransactionSearch(env, {
      query,
      userIds: [clientId],
      ledgerUserId: clientId,
      optOutUserId: clientId,
      method,
      limit,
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

    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "transactions.search",
      metadata:   { route: "api/coach/clients/[clientId]/transactions/search" },
    });

    if (hits.length === 0) {
      return NextResponse.json({ query, method, transactions: [], intent: intentWire } satisfies TransactionSearchResponse);
    }

    const ids = hits.map((h) => h.transactionId);
    const placeholders = ids.map(() => "?").join(",");
    const { results } = await ledgerForUser(clientId, env)
      .prepare(
        `SELECT id, date, name, merchant_name, amount_cents, pending, notes,
                category_id, account_id
         FROM transactions
         WHERE user_id = ? AND id IN (${placeholders})`,
      )
      .bind(clientId, ...ids)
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

    // Category names resolve against the CLIENT's categories (ids are
    // per-user — the coach's own categories would all miss).
    const catIds = [...new Set((results ?? []).map((r) => r.category_id).filter((x): x is string => !!x))];
    const catMap = new Map<string, { name: string; icon: string; color: string }>();
    if (catIds.length > 0) {
      const ph = catIds.map(() => "?").join(",");
      const r = await env.DB_CORE
        .prepare(`SELECT id, name, icon, color FROM categories WHERE user_id = ? AND id IN (${ph})`)
        .bind(clientId, ...catIds)
        .all<{ id: string; name: string; icon: string; color: string }>();
      for (const c of r.results ?? []) catMap.set(c.id, c);
    }

    const byId = new Map((results ?? []).map((r) => [r.id, r]));
    const body: TransactionSearchResponse = {
      query,
      method,
      transactions: hits.flatMap((h) => {
        const r = byId.get(h.transactionId);
        if (!r) return [];
        const cat = r.category_id ? catMap.get(r.category_id) ?? null : null;
        return [{
          id:           r.id,
          date:         r.date,
          name:         r.name,
          merchantName: r.merchant_name,
          amountCents:  r.amount_cents,
          pending:      r.pending === 1,
          notes:        r.notes,
          category:     cat ? { name: cat.name, icon: cat.icon, color: cat.color } : null,
          // Account identifiers are deliberately withheld from the coach
          // surface (matches the read-only mirror's privacy posture).
          account:      null,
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
    log.error("search_failed", { userId: user.id, clientId, err });
    return serverError("Search is temporarily unavailable.");
  }
}
