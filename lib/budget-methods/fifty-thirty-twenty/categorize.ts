/**
 * 50/30/20 transaction→bucket mapping via Workers AI.
 *
 * Mapping is LAZY: the 50/30/20 dashboard read path calls
 * mapUnmappedToBuckets for the current month's unmapped spend (capped),
 * persisting results as source='ai' rows. Manual user assignments
 * (dbUpsertBucketMapping source='manual') always win — AI inserts use
 * INSERT OR IGNORE and never overwrite an existing row.
 *
 * Confidence threshold is 0.7 (CLAUDE.md rule): below it the transaction is
 * left unmapped for manual review. Borderline-at-or-above rows are still
 * written as source='ai' so a coach can tell model-assigned from
 * user-confirmed. An unknown category_id degrades to a bucket-only mapping
 * (category_id NULL) — the bucket actual still counts it.
 *
 * Cost guards mirror lib/budget-methods/zero-based/categorize.ts: the global
 * daily AI budget breaker, recordAiCalls per batch, and a per-call volume cap.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { aiBudgetExhausted, recordAiCalls } from "@/lib/ai/budget";
import { logger } from "@/lib/log";
import {
  buildFiftyThirtyTwentyMappingPrompt,
  FIFTY_THIRTY_TWENTY_RESPONSE_FORMAT,
  type FiftyThirtyTwentyPromptCategory,
  type FiftyThirtyTwentyPromptTxn,
} from "@/lib/budget-methods/fifty-thirty-twenty/prompts";
import {
  dbInsertAiBucketMappings,
  dbListFiftyThirtyTwentyCategories,
  type FiftyThirtyTwentyBucket,
} from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { FIFTY_THIRTY_TWENTY_BUCKETS } from "@/lib/budget-methods/types";

const log = logger.child({ module: "budget-methods.fifty-thirty-twenty.categorize" });

/** Below this the model's pick is discarded and the transaction stays
 *  unmapped for manual review. Tune from real usage; default 0.7. */
export const CONFIDENCE_THRESHOLD = 0.7;

const BATCH_SIZE = 20;
/** Per-call ceiling — the dashboard read path must never fan out into a
 *  first-link backfill's worth of model calls. */
const MAX_PER_CALL = 100;
// Same short-classification model the Plaid + zero-based categorizers use.
const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export interface FiftyThirtyTwentyMappingResult {
  bucket: FiftyThirtyTwentyBucket | null;
  categoryId: string | null;
  confidence: number;
}

interface ModelResponse {
  response?: string | unknown[] | Record<string, unknown>;
}

function tryExtractArray(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    for (const key of ["results", "output", "response", "data"] as const) {
      const v = (raw as Record<string, unknown>)[key];
      if (Array.isArray(v)) return v;
    }
    return null;
  }
  if (typeof raw === "string") {
    const m = raw.match(/\[[\s\S]*\]/);
    if (m) {
      try { return JSON.parse(m[0]) as unknown[]; } catch { return null; }
    }
  }
  return null;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Batch-map transactions to buckets against the user's example categories.
 * Returns one entry per input transaction; bucket is null when the model
 * failed, picked an unknown bucket, or confidence < CONFIDENCE_THRESHOLD.
 */
export async function mapTransactionsToBuckets(
  env: CompoundEnv,
  transactions: FiftyThirtyTwentyPromptTxn[],
  categories: FiftyThirtyTwentyPromptCategory[],
): Promise<Map<string, FiftyThirtyTwentyMappingResult>> {
  const results = new Map<string, FiftyThirtyTwentyMappingResult>();
  for (const t of transactions) results.set(t.id, { bucket: null, categoryId: null, confidence: 0 });
  if (transactions.length === 0) return results;

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return results;
  }

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const validCategoryIds = new Set(categories.map((c) => c.id));
  const batches = chunk(toMap, BATCH_SIZE);
  await recordAiCalls(env, batches.length);

  await Promise.all(batches.map(async (batch) => {
    try {
      const out = (await env.AI.run(MODEL, {
        messages:        [{ role: "user", content: buildFiftyThirtyTwentyMappingPrompt(batch, categories) }],
        max_tokens:      1400,
        response_format: FIFTY_THIRTY_TWENTY_RESPONSE_FORMAT,
      }, aiRunGatewayOpts("fifty_thirty_twenty_mapping", 60 * 60 * 24 * 7))) as ModelResponse;

      const parsed = tryExtractArray(out.response ?? "");
      if (!parsed) throw new Error("no parseable JSON in response");

      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        const id = typeof r.id === "string" ? r.id : null;
        const rawBucket = typeof r.bucket === "string" ? r.bucket : null;
        const bucket = rawBucket && (FIFTY_THIRTY_TWENTY_BUCKETS as readonly string[]).includes(rawBucket)
          ? (rawBucket as FiftyThirtyTwentyBucket)
          : null;
        const rawCategoryId = typeof r.category_id === "string" ? r.category_id : null;
        const categoryId = rawCategoryId && validCategoryIds.has(rawCategoryId) ? rawCategoryId : null;
        const rawConf = typeof r.confidence === "number" ? r.confidence : 0;
        const confidence = Math.max(0, Math.min(1, rawConf));
        if (!id || !results.has(id)) continue;
        if (bucket && confidence >= CONFIDENCE_THRESHOLD) {
          results.set(id, { bucket, categoryId, confidence });
        } else {
          results.set(id, { bucket: null, categoryId: null, confidence });
        }
      }
    } catch (err) {
      // No merchant names or raw model output in logs (financial PII).
      log.error("batch_failed", { size: batch.length, err });
    }
  }));

  return results;
}

/**
 * Map a user's unmapped current-month transactions and persist the confident
 * results as source='ai' rows. Returns how many mappings were written.
 * Best-effort: any failure leaves transactions unmapped for manual review.
 */
export async function mapUnmappedToBuckets(
  env: CompoundEnv,
  userId: string,
  unmapped: Array<{ id: string; merchant: string; amountCents: number }>,
): Promise<number> {
  if (unmapped.length === 0) return 0;
  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  if (await isAiOptedOut(userId, env)) return 0;
  const categories = await dbListFiftyThirtyTwentyCategories(env.DB_CORE, userId);

  const mapped = await mapTransactionsToBuckets(
    env,
    unmapped.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
    categories.map((c) => ({ id: c.id, bucket: c.bucket, name: c.name })),
  );

  const inserts: Array<{ transactionId: string; bucket: FiftyThirtyTwentyBucket; categoryId: string | null }> = [];
  for (const [txnId, r] of mapped) {
    if (r.bucket) inserts.push({ transactionId: txnId, bucket: r.bucket, categoryId: r.categoryId });
  }
  // Systemic-degradation signal (Gap 7): a sizeable pass where NOTHING met
  // the confidence threshold — grouped per method in Sentry. (No merchants.)
  if (unmapped.length >= 10 && inserts.length === 0) {
    log.error("ai_confidence_degradation", {
      userId, attempted: unmapped.length,
      err: new Error("50/30/20 mapping pass wrote 0 mappings"),
      fingerprint: ["ai_confidence_degradation", "fifty_thirty_twenty"],
    });
  }
  await dbInsertAiBucketMappings(env.DB_CORE, userId, inserts);
  if (inserts.length > 0) {
    // Re-stamp semantic-search metadata for the newly mapped rows
    // (best-effort — never blocks the mapping pass).
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) =>
        refreshTransactionEmbeddings(env, userId, inserts.map((i) => i.transactionId)))
      .catch(() => { /* covered by the nightly backfill */ });
  }
  return inserts.length;
}
