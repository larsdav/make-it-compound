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
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { applyMappingRules } from "@/lib/budget-methods/mapping-rules";
import { applyCategoryLinks } from "@/lib/budget-methods/category-links";
import { partitionAbstained } from "@/lib/budget-methods/merchant-automap";
import { aiBudgetExhausted, recordAiCalls } from "@/lib/ai/budget";
import { runMappingBatch, recentlyFailedMapIds, recordFailedMapIds } from "@/lib/budget-methods/categorize-shared";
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

export interface CustomMappingResult {
  bucketId: string | null;
  confidence: number;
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
): Promise<{ results: Map<string, CustomMappingResult>; aiRan: boolean; respondedIds: Set<string> }> {
  // aiRan distinguishes "the model ran and produced a confident-free result"
  // (a real degradation signal) from "the model never ran" — budget exhausted
  // or every batch threw (already logged as batch_failed). The caller gates
  // the Gap-7 ai_confidence_degradation alert on it to avoid false positives.
  // respondedIds tracks WHICH ids belonged to a batch that returned a parseable
  // response — with parallel batches, aiRan=true only proves SOME batch ran, so
  // the negative-cache write must key off per-id membership, not the flag.
  const results = new Map<string, CustomMappingResult>();
  const respondedIds = new Set<string>();
  for (const t of transactions) results.set(t.id, { bucketId: null, confidence: 0 });
  if (transactions.length === 0 || buckets.length === 0) return { results, aiRan: false, respondedIds };

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return { results, aiRan: false, respondedIds };
  }

  let aiRan = false;

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const bucketById = new Map(buckets.map((b) => [b.id, b]));
  const responseFormat = buildCustomResponseFormat(buckets.map((b) => b.id));
  const batches = chunk(toMap, BATCH_SIZE);
  await recordAiCalls(env, batches.length);

  await Promise.all(batches.map(async (batch) => {
    try {
      const parsed = await runMappingBatch(env, {
        feature: "custom_method_mapping",
        prompt:  buildCustomMappingPrompt(batch, buckets),
        responseFormat,
      });
      aiRan = true; // the model call returned (vs. threw / was skipped)
      for (const t of batch) respondedIds.add(t.id);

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
      // No merchant names or raw model output in logs (financial PII) —
      // the error message carries a shape-only response descriptor.
      log.error("batch_failed", { size: batch.length, err });
    }
  }));

  return { results, aiRan, respondedIds };
}

/**
 * Map a user's unmapped current-month transactions against their SNAPSHOT
 * buckets and persist the confident results. Returns how many mappings were
 * written. Best-effort: any failure leaves transactions unmapped for manual
 * review.
 */
export async function mapUnmappedToCustomBuckets(
  env: CompoundEnv,
  ownerId: string,
  unmapped: Array<{ id: string; merchant: string; amountCents: number }>,
  source: CustomMappingSource = "ai",
  /** The user the transactions belong to — a household partner when their
   *  own-account spend is mapped into the OWNER's snapshot buckets. The
   *  snapshot, rules/links and abstain list stay owner-keyed; the mapping ROW,
   *  the AI opt-out check and the embedding namespace use writerId. Defaults to
   *  the owner. */
  writerId: string = ownerId,
): Promise<number> {
  if (unmapped.length === 0) return 0;
  const setup = await dbGetCustomClientSetup(env.DB_CORE, ownerId);
  if (!setup) return 0;

  // Everything-stores (Amazon, eBay, …) and any merchant the user marked
  // "never auto-categorize" (migration 0105) are left for manual per-order
  // assignment — never sent to rules/links/AI. They stay in the review queue.
  const { autoMappable } = await partitionAbstained(env, ownerId, unmapped);
  if (autoMappable.length === 0) return 0;
  unmapped = autoMappable;

  const buckets: CustomPromptBucket[] = setup.snapshot.buckets
    .filter((b) => !b.archived)
    .map((b) => ({
      id:                  b.id,
      name:                b.name,
      description:         b.description,
      exampleTransactions: b.example_transactions,
    }));

  // Deterministic merchant rules first (migration 0097) — replay of the
  // client's own past assignments, validated against the SNAPSHOT's active
  // buckets (never the live template). No model involved, so this runs even
  // for AI-opted-out users; only the remainder goes to the AI batch.
  const validTargets = new Set(buckets.map((b) => b.id));
  const ruleMatches = await applyMappingRules(env, ownerId, "custom", unmapped, validTargets, writerId);
  // Category links (migration 0098) — general where merchant rules are
  // specific, so they only claim what rules left over.
  const ruleMappedIds = new Set(ruleMatches.map((m) => m.transactionId));
  const linkMatches = await applyCategoryLinks(
    env, ownerId, "custom", unmapped.filter((t) => !ruleMappedIds.has(t.id)), validTargets, writerId,
  );
  await dbInsertAiCustomMappings(
    env.DB_CORE, writerId,
    [...ruleMatches, ...linkMatches].map((m) => ({
      transactionId: m.transactionId,
      bucketId:      m.targetId,
      confidence:    1, // deterministic replay of an explicit user decision
      source:        "rule" as CustomMappingSource,
    })),
  );
  for (const m of linkMatches) ruleMappedIds.add(m.transactionId);
  const remaining = unmapped.filter((t) => !ruleMappedIds.has(t.id));

  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  const inserts: Array<{ transactionId: string; bucketId: string; confidence: number; source: CustomMappingSource }> = [];
  if (remaining.length > 0 && !(await isAiOptedOut(writerId, env))) {
    // Negative cache (2026-07-10, categorize-shared.ts): exclude ids that
    // stayed below threshold on a recent pass BEFORE building this batch —
    // see the zero-based categorizer for the full rationale. Note this is
    // orthogonal to the snapshot-vs-live-template distinction above: a coach
    // override triggers a SEPARATE one-shot recategorizeRecentTransactions
    // pass (lib/budget-methods/custom/recategorize.ts) that calls the batch
    // mapper directly and never touches this cache, so a bucket-set change
    // re-judges immediately rather than waiting out the 48h TTL.
    const stillFailing = await recentlyFailedMapIds(env, "custom", writerId);
    const toAttempt = remaining.filter((t) => !stillFailing.has(t.id));

    const { results: mapped, aiRan, respondedIds } = await mapTransactionsToCustomBuckets(
      env,
      toAttempt.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
      buckets,
    );

    for (const [txnId, r] of mapped) {
      if (r.bucketId) inserts.push({ transactionId: txnId, bucketId: r.bucketId, confidence: r.confidence, source });
    }
    // Systemic-degradation signal (Gap 7): a sizeable pass where the model RAN
    // but NOTHING met the confidence threshold. Gated on aiRan so
    // budget-exhaustion and total batch failure (already logged as
    // budget_exhausted_skip / batch_failed) don't masquerade as degradation.
    // Grouped per method in Sentry. (No merchants.)
    if (aiRan && remaining.length >= 10 && inserts.length === 0) {
      log.error("ai_confidence_degradation", {
        userId: writerId, attempted: remaining.length,
        err: new Error("custom mapping pass wrote 0 mappings"),
        fingerprint: ["ai_confidence_degradation", "custom"],
      });
    }
    // Only ids from a batch that actually ran are eligible for the negative
    // cache — a parse failure / thrown batch must never poison it.
    if (aiRan) {
      const newlyFailed = toAttempt
        .map((t) => t.id)
        .filter((id) => respondedIds.has(id) && !mapped.get(id)?.bucketId);
      await recordFailedMapIds(env, "custom", writerId, stillFailing, newlyFailed);
    }
    await dbInsertAiCustomMappings(env.DB_CORE, writerId, inserts);
  }

  const writtenIds = [...ruleMappedIds, ...inserts.map((i) => i.transactionId)];
  if (writtenIds.length > 0) {
    // Re-stamp semantic-search metadata for the newly mapped rows
    // (best-effort — never blocks the mapping pass). Embeddings are per-user
    // namespaced → use the transaction owner.
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) =>
        refreshTransactionEmbeddings(env, writerId, writtenIds))
      .catch(() => { /* covered by the nightly backfill */ });
  }
  return writtenIds.length;
}
