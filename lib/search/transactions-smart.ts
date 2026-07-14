/**
 * Smart transaction search — the pipeline behind POST
 * /api/app/transactions/search and the coach mirror (2026-07-14; contract in
 * specs/ai-features.md §Semantic transaction search).
 *
 * Each leg does what it's good at:
 *   1. INTENT  — parse the query into structured constraints
 *      (lib/search/txn-query-intent.ts; deterministic always, AI upgrade when
 *      the caller isn't AI-opted-out).
 *   2. EXACT   — SQL against the ledger (source of truth for numbers/dates):
 *      date range, amount bounds, direction, merchant keyword LIKE.
 *   3. SEMANTIC — Vectorize over the fuzzy remainder only ("coffee"), then
 *      POST-FILTERED by the structured constraints (cosine similarity happily
 *      returns a $6 March latte for "over $20 last month" otherwise).
 *   4. RERANK  — bge-reranker over the merged set (best-effort, order-only).
 *
 * Merge order: semantic hits first (they carry relevance), then exact-leg
 * extras by recency. A pure-filter query (no fuzzy remainder) is SQL-only.
 *
 * Isolation invariants unchanged: the Vectorize leg uses the metadata
 * userId filter via searchTransactions; the SQL leg binds the same verified
 * userIds. `optOutUserId` gates BOTH the AI intent parse and the reranker —
 * the reranker sees transaction text, so it falls under the opt-out contract.
 */

import { searchTransactions, type TransactionSearchHit } from "@/lib/ai/embeddings";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { withAiBudget } from "@/lib/ai/budget";
import { ledgerForUser } from "@/lib/db/ledger";
import type { CompoundEnv } from "@/lib/db/env";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import {
  parseTxnQueryDeterministic,
  parseTxnQueryAi,
  hasStructure,
  type TxnSearchIntent,
} from "@/lib/search/txn-query-intent";
import { logger } from "@/lib/log";

const log = logger.child({ module: "search.transactions-smart" });

const RERANK_MODEL = "@cf/baai/bge-reranker-base";
const EXACT_LEG_LIMIT = 60;

export type SmartHitSource = "semantic" | "exact" | "both";

export interface SmartSearchHit extends TransactionSearchHit {
  source: SmartHitSource;
}

export interface SmartSearchOutcome {
  intent: TxnSearchIntent;
  hits: SmartSearchHit[];
}

export interface SmartSearchOptions {
  query: string;
  /** Verified scope (household member ids, or the single client id). */
  userIds: string[];
  /** Ledger routing id (the caller / the client). */
  ledgerUserId: string;
  /** Whose AI opt-out gates the model calls: the user whose DATA is searched. */
  optOutUserId: string;
  method: BudgetMethod | null;
  limit: number;
  now?: Date;
  /** Skip the LLM intent upgrade + rerank — deterministic-only fast path.
   *  Clients race fast+full requests and swap in the full result (2026-07-14
   *  latency polish); results are a strict subset in quality, never wrong. */
  fast?: boolean;
}

/** Does a hit satisfy the structured constraints? Metadata `amount` is signed
 *  dollars (Plaid convention: positive = money out). */
export function hitMatchesIntent(
  h: { amount: number; date: string },
  i: TxnSearchIntent,
): boolean {
  if (i.dateFrom && h.date < i.dateFrom) return false;
  if (i.dateTo && h.date > i.dateTo) return false;
  const absCents = Math.round(Math.abs(h.amount) * 100);
  if (i.amountMinCents !== null && absCents < i.amountMinCents) return false;
  if (i.amountMaxCents !== null && absCents > i.amountMaxCents) return false;
  if (i.direction === "spend" && h.amount <= 0) return false;
  if (i.direction === "income" && h.amount >= 0) return false;
  return true;
}

/** Merge the two legs: semantic order first, exact extras by recency. */
export function mergeLegs(
  semantic: TransactionSearchHit[],
  exact: TransactionSearchHit[],
  limit: number,
): SmartSearchHit[] {
  const out: SmartSearchHit[] = [];
  const byId = new Map<string, SmartSearchHit>();
  for (const h of semantic) {
    const hit: SmartSearchHit = { ...h, source: "semantic" };
    byId.set(h.transactionId, hit);
    out.push(hit);
  }
  for (const h of exact) {
    const existing = byId.get(h.transactionId);
    if (existing) { existing.source = "both"; continue; }
    out.push({ ...h, source: "exact" });
  }
  return out.slice(0, limit);
}

export async function smartTransactionSearch(
  env: CompoundEnv,
  opts: SmartSearchOptions,
): Promise<SmartSearchOutcome> {
  const now = opts.now ?? new Date();
  const optedOut = await isAiOptedOut(opts.optOutUserId, env).catch(() => true);

  // 1. Intent — deterministic always; AI upgrade when allowed (and not fast).
  const det = parseTxnQueryDeterministic(opts.query, now);
  const intent = optedOut || opts.fast ? det : await parseTxnQueryAi(env, opts.query, now, det);

  // 2. The two legs run concurrently.
  const wantSemantic = intent.semanticText.length > 0;
  const wantExact = hasStructure(intent) || intent.merchantTokens.length > 0;
  const [semanticRaw, exact] = await Promise.all([
    wantSemantic
      ? searchTransactions(intent.semanticText, opts.userIds, env, {
          limit: Math.min(Math.max(opts.limit * 2, 20), 30),
          method: opts.method,
        })
      : Promise.resolve([] as TransactionSearchHit[]),
    wantExact ? exactLeg(env, opts, intent) : Promise.resolve([] as TransactionSearchHit[]),
  ]);

  // 3. Post-filter the semantic leg by the structured constraints.
  const semantic = semanticRaw.filter((h) => hitMatchesIntent(h, intent));

  let hits = mergeLegs(semantic, exact, opts.limit);

  // 4. Rerank (best-effort; sees txn text → opt-out-gated; skipped on fast).
  if (!optedOut && !opts.fast && wantSemantic && hits.length > 3) {
    hits = await rerank(env, opts.query, hits).catch((err) => {
      log.warn("rerank_failed", { err: String(err) });
      return hits;
    });
  }

  return { intent, hits };
}

/** Exact SQL leg. Same verified-scope binds as the routes' hydration query. */
async function exactLeg(
  env: CompoundEnv,
  opts: SmartSearchOptions,
  intent: TxnSearchIntent,
): Promise<TransactionSearchHit[]> {
  const where: string[] = [];
  const binds: unknown[] = [];

  where.push(`user_id IN (${opts.userIds.map(() => "?").join(",")})`);
  binds.push(...opts.userIds);
  if (intent.dateFrom) { where.push("date >= ?"); binds.push(intent.dateFrom); }
  if (intent.dateTo) { where.push("date <= ?"); binds.push(intent.dateTo); }
  if (intent.amountMinCents !== null) { where.push("ABS(amount_cents) >= ?"); binds.push(intent.amountMinCents); }
  if (intent.amountMaxCents !== null) { where.push("ABS(amount_cents) <= ?"); binds.push(intent.amountMaxCents); }
  // Plaid sign convention: positive amount_cents = money out.
  if (intent.direction === "spend") where.push("amount_cents > 0");
  if (intent.direction === "income") where.push("amount_cents < 0");
  if (intent.merchantTokens.length > 0) {
    const likes = intent.merchantTokens.map(() => "LOWER(COALESCE(merchant_name, name)) LIKE ?");
    where.push(`(${likes.join(" OR ")})`);
    binds.push(...intent.merchantTokens.map((t) => `%${t.replace(/[%_]/g, "")}%`));
  }

  const { results } = await ledgerForUser(opts.ledgerUserId, env)
    .prepare(
      `SELECT id, date, COALESCE(merchant_name, name) AS merchant, amount_cents
       FROM transactions
       WHERE ${where.join(" AND ")}
       ORDER BY date DESC
       LIMIT ${EXACT_LEG_LIMIT}`,
    )
    .bind(...binds)
    .all<{ id: string; date: string; merchant: string; amount_cents: number }>();

  return (results ?? []).map((r) => ({
    transactionId: r.id,
    // Constraint-verified, not similarity-scored — pinned 1.0 by convention.
    score: 1,
    merchant: r.merchant,
    category: "",
    amount: r.amount_cents / 100,
    date: r.date,
    budgetMethod: null,
    bucketOrCategory: null,
  }));
}

/** Order-only rerank of the merged hits against the original query. */
async function rerank(
  env: CompoundEnv,
  query: string,
  hits: SmartSearchHit[],
): Promise<SmartSearchHit[]> {
  const ai = (env as unknown as { AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> } }).AI;
  if (!ai) return hits;
  return withAiBudget(
    env,
    "txn_search_rerank",
    async () => {
      const res = (await ai.run(RERANK_MODEL, {
        query,
        contexts: hits.map((h) => ({
          text: `${h.merchant} ${h.category} $${Math.abs(h.amount).toFixed(2)} ${h.date}`,
        })),
      })) as { response?: Array<{ id: number; score: number }> };
      const ranked = res?.response;
      if (!Array.isArray(ranked) || ranked.length === 0) return hits;
      const order = [...ranked].sort((a, b) => b.score - a.score);
      const seen = new Set<number>();
      const out: SmartSearchHit[] = [];
      for (const r of order) {
        const h = hits[r.id];
        if (h && !seen.has(r.id)) { seen.add(r.id); out.push(h); }
      }
      for (let idx = 0; idx < hits.length; idx++) {
        if (!seen.has(idx)) out.push(hits[idx]!);
      }
      return out;
    },
    () => hits,
  );
}
