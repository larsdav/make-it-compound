/**
 * Custom-method transaction→bucket mapping via Workers AI.
 *
 * Mapping is LAZY: the custom dashboard read path calls mapUnmappedToBuckets
 * for the current month's unmapped spend (capped), persisting results as
 * source='ai' rows. Manual user assignments (dbUpsertCustomMapping
 * source='manual') always win — AI inserts use INSERT OR IGNORE and never
 * overwrite an existing row.
 *
 * Categorization runs against the client's TEMPLATE SNAPSHOT, never the live
 * template — a coach editing their template mid-stream can't change what a
 * client's transactions are judged against (specs/budget-methods.md).
 *
 * Confidence thresholds (CLAUDE.md rule): 0.7 default; 0.8 when the chosen
 * bucket has NO example transactions (the model has less context, so we
 * demand more certainty). Below threshold the transaction stays unmapped for
 * manual review; near-misses are logged (no PII) as threshold-tuning data.
 *
 * Cost guards mirror the other methods' categorizers: the global daily AI
 * budget breaker, recordAiCalls per batch, and a per-call volume cap.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { aiBudgetExhausted, recordAiCalls } from "@/lib/ai/budget";
import { logger } from "@/lib/log";
import {
  buildCustomMappingPrompt,
  buildCustomResponseFormat,
  type CustomPromptBucket,
  type CustomPromptTxn,
} from "@/lib/budget-methods/custom/prompts";
import {
  dbGetCustomClientSetup,
  dbInsertAiCustomMappings,
  type CustomMappingSource,
} from "@/lib/budget-methods/custom/setup";

const log = logger.child({ module: "budget-methods.custom.categorize" });

/** Default — below this the model's pick is discarded and the transaction
 *  stays unmapped for manual review. */
export const CONFIDENCE_THRESHOLD = 0.7;
/** Raised threshold when the chosen bucket has no example transactions. */
export const CONFIDENCE_THRESHOLD_NO_EXAMPLES = 0.8;

const BATCH_SIZE = 20;
/** Per-call ceiling — the dashboard read path must never fan out into a
 *  first-link backfill's worth of model calls. */
const MAX_PER_CALL = 100;
// Same short-classification model the other method categorizers use.
const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export interface CustomMappingResult {
  bucketId: string | null;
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
 * Batch-map transactions against the client's snapshot buckets. Returns one
 * entry per input transaction; bucketId is null when the model failed,
 * picked an unknown bucket, or confidence fell below the bucket's threshold.
 */
export async function mapTransactionsToCustomBuckets(
  env: CompoundEnv,
  transactions: CustomPromptTxn[],
  buckets: CustomPromptBucket[],
): Promise<Map<string, CustomMappingResult>> {
  const results = new Map<string, CustomMappingResult>();
  for (const t of transactions) results.set(t.id, { bucketId: null, confidence: 0 });
  if (transactions.length === 0 || buckets.length === 0) return results;

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return results;
  }

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const bucketById = new Map(buckets.map((b) => [b.id, b]));
  const responseFormat = buildCustomResponseFormat(buckets.map((b) => b.id));
  const batches = chunk(toMap, BATCH_SIZE);
  await recordAiCalls(env, batches.length);

  await Promise.all(batches.map(async (batch) => {
    try {
      const out = (await env.AI.run(MODEL, {
        messages:        [{ role: "user", content: buildCustomMappingPrompt(batch, buckets) }],
        max_tokens:      1400,
        response_format: responseFormat,
      }, aiRunGatewayOpts("custom_method_mapping", 60 * 60 * 24 * 7))) as ModelResponse;

      const parsed = tryExtractArray(out.response ?? "");
      if (!parsed) throw new Error("no parseable JSON in response");

      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        const id = typeof r.id === "string" ? r.id : null;
        const rawBucketId = typeof r.bucket_id === "string" ? r.bucket_id : null;
        const bucket = rawBucketId ? bucketById.get(rawBucketId) ?? null : null;
        const rawConf = typeof r.confidence === "number" ? r.confidence : 0;
        const confidence = Math.max(0, Math.min(1, rawConf));
        if (!id || !results.has(id)) continue;
        if (!bucket) {
          results.set(id, { bucketId: null, confidence });
          continue;
        }
        const threshold = bucket.exampleTransactions.length > 0
          ? CONFIDENCE_THRESHOLD
          : CONFIDENCE_THRESHOLD_NO_EXAMPLES;
        if (confidence >= threshold) {
          results.set(id, { bucketId: bucket.id, confidence });
        } else {
          // Threshold-tuning data: how close the discarded picks were.
          // No merchant names or bucket names in logs (financial PII).
          if (confidence >= threshold - 0.05) {
            log.info("near_threshold_discard", { confidence, threshold });
          }
          results.set(id, { bucketId: null, confidence });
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
 * Map a user's unmapped current-month transactions against their SNAPSHOT
 * buckets and persist the confident results. Returns how many mappings were
 * written. Best-effort: any failure leaves transactions unmapped for manual
 * review.
 */
export async function mapUnmappedToCustomBuckets(
  env: CompoundEnv,
  userId: string,
  unmapped: Array<{ id: string; merchant: string; amountCents: number }>,
  source: CustomMappingSource = "ai",
): Promise<number> {
  if (unmapped.length === 0) return 0;
  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  if (await isAiOptedOut(userId, env)) return 0;
  const setup = await dbGetCustomClientSetup(env.DB_CORE, userId);
  if (!setup) return 0;

  const buckets: CustomPromptBucket[] = setup.snapshot.buckets
    .filter((b) => !b.archived)
    .map((b) => ({
      id:                  b.id,
      name:                b.name,
      description:         b.description,
      exampleTransactions: b.example_transactions,
    }));

  const mapped = await mapTransactionsToCustomBuckets(
    env,
    unmapped.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
    buckets,
  );

  const inserts: Array<{ transactionId: string; bucketId: string; confidence: number; source: CustomMappingSource }> = [];
  for (const [txnId, r] of mapped) {
    if (r.bucketId) inserts.push({ transactionId: txnId, bucketId: r.bucketId, confidence: r.confidence, source });
  }
  // Systemic-degradation signal (Gap 7): a sizeable pass where NOTHING met
  // the confidence threshold — grouped per method in Sentry. (No merchants.)
  if (unmapped.length >= 10 && inserts.length === 0) {
    log.error("ai_confidence_degradation", {
      userId, attempted: unmapped.length,
      err: new Error("custom mapping pass wrote 0 mappings"),
      fingerprint: ["ai_confidence_degradation", "custom"],
    });
  }
  await dbInsertAiCustomMappings(env.DB_CORE, userId, inserts);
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
