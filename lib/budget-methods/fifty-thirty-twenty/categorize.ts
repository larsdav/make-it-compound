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
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { applyMappingRules } from "@/lib/budget-methods/mapping-rules";
import { applyCategoryLinks } from "@/lib/budget-methods/category-links";
import { partitionAbstained } from "@/lib/budget-methods/merchant-automap";
import { aiBudgetExhausted, recordAiCalls } from "@/lib/ai/budget";
import { runMappingBatch, recentlyFailedMapIds, recordFailedMapIds } from "@/lib/budget-methods/categorize-shared";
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
import { resolveFiftyThirtyTwentyPfc } from "@/lib/budget-methods/fifty-thirty-twenty/pfc-mapping";

const log = logger.child({ module: "budget-methods.fifty-thirty-twenty.categorize" });

/** Below this the model's pick is discarded and the transaction stays
 *  unmapped for manual review. Tune from real usage; default 0.7. */
export const CONFIDENCE_THRESHOLD = 0.7;

const BATCH_SIZE = 20;
/** Per-call ceiling — the dashboard read path must never fan out into a
 *  first-link backfill's worth of model calls. */
const MAX_PER_CALL = 100;

export interface FiftyThirtyTwentyMappingResult {
  bucket: FiftyThirtyTwentyBucket | null;
  categoryId: string | null;
  confidence: number;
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
): Promise<{ results: Map<string, FiftyThirtyTwentyMappingResult>; aiRan: boolean; respondedIds: Set<string> }> {
  // aiRan distinguishes "the model ran and produced a confident-free result"
  // (a real degradation signal) from "the model never ran" — budget exhausted
  // or every batch threw (already logged as batch_failed). The caller gates
  // the Gap-7 ai_confidence_degradation alert on it to avoid false positives.
  // respondedIds tracks WHICH ids belonged to a batch that returned a parseable
  // response — with parallel batches, aiRan=true only proves SOME batch ran, so
  // the negative-cache write must key off per-id membership, not the flag.
  const results = new Map<string, FiftyThirtyTwentyMappingResult>();
  const respondedIds = new Set<string>();
  for (const t of transactions) results.set(t.id, { bucket: null, categoryId: null, confidence: 0 });
  if (transactions.length === 0) return { results, aiRan: false, respondedIds };

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return { results, aiRan: false, respondedIds };
  }

  let aiRan = false;

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const validCategoryIds = new Set(categories.map((c) => c.id));
  const batches = chunk(toMap, BATCH_SIZE);
  await recordAiCalls(env, batches.length);

  await Promise.all(batches.map(async (batch) => {
    try {
      const parsed = await runMappingBatch(env, {
        feature:        "fifty_thirty_twenty_mapping",
        prompt:         buildFiftyThirtyTwentyMappingPrompt(batch, categories),
        responseFormat: FIFTY_THIRTY_TWENTY_RESPONSE_FORMAT,
      });
      aiRan = true; // the model call returned (vs. threw / was skipped)
      for (const t of batch) respondedIds.add(t.id);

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
      // No merchant names or raw model output in logs (financial PII) —
      // the error message carries a shape-only response descriptor.
      log.error("batch_failed", { size: batch.length, err });
    }
  }));

  return { results, aiRan, respondedIds };
}

/**
 * Map a user's unmapped current-month transactions and persist the confident
 * results as source='ai' rows. Returns how many mappings were written.
 * Best-effort: any failure leaves transactions unmapped for manual review.
 */
export async function mapUnmappedToBuckets(
  env: CompoundEnv,
  ownerId: string,
  unmapped: Array<{
    id: string; merchant: string; amountCents: number;
    /** Plaid's own classification (migration 0140, read off `transactions`
     *  at this lazy read-time call) — used for the pre-AI static-map pass
     *  below. Absent on pre-0140 rows or manual entries; falls through to
     *  rules/links/AI exactly as before. */
    pfcPrimary?: string | null; pfcDetailed?: string | null; pfcConfidence?: string | null;
  }>,
  /** The user the transactions belong to — a household partner when their
   *  own-account spend is mapped into the OWNER's buckets. Rules/links/abstain
   *  and the AI example categories stay owner-keyed; the mapping ROW, the AI
   *  opt-out check and the embedding namespace use writerId. Defaults to owner. */
  writerId: string = ownerId,
): Promise<number> {
  if (unmapped.length === 0) return 0;

  // Everything-stores (Amazon, eBay, …) and any merchant the user marked
  // "never auto-categorize" (migration 0105) are left for manual per-order
  // assignment — never sent to rules/links/AI. They stay in the review queue.
  const { autoMappable } = await partitionAbstained(env, ownerId, unmapped);
  if (autoMappable.length === 0) return 0;
  unmapped = autoMappable;

  // Deterministic merchant rules first (migration 0097) — replay of the
  // user's own past assignments. No model involved, so this runs even for
  // AI-opted-out users; only the remainder goes to the AI batch. Targets are
  // the static bucket keys.
  const validTargets = new Set<string>(["needs", "wants", "savings"]);
  const ruleMatches = await applyMappingRules(env, ownerId, "fifty_thirty_twenty", unmapped, validTargets, writerId);
  // Category links (migration 0098) — general where merchant rules are
  // specific, so they only claim what rules left over.
  const ruleMappedIds = new Set(ruleMatches.map((m) => m.transactionId));
  const linkMatches = await applyCategoryLinks(
    env, ownerId, "fifty_thirty_twenty", unmapped.filter((t) => !ruleMappedIds.has(t.id)), validTargets, writerId,
  );
  await dbInsertAiBucketMappings(
    env.DB_CORE, writerId,
    [...ruleMatches, ...linkMatches].map((m) => ({
      transactionId: m.transactionId,
      bucket:        m.targetId as FiftyThirtyTwentyBucket,
      categoryId:    null,
    })),
    "rule",
  );
  for (const m of linkMatches) ruleMappedIds.add(m.transactionId);
  let remaining = unmapped.filter((t) => !ruleMappedIds.has(t.id));

  // Pre-AI static PFC pass (migration 0141) — Plaid's own classifier, applied
  // ONLY when Plaid's confidence_level is VERY_HIGH (the most conservative
  // gate: a wrong bucket here isn't as easily corrected as a wrong system
  // category). Runs even for AI-opted-out users, same as rules/links above —
  // no model call involved. Never assigns 'savings' (see pfc-mapping.ts).
  const pfcMatches: Array<{ transactionId: string; bucket: FiftyThirtyTwentyBucket; categoryId: null }> = [];
  for (const t of remaining) {
    if (t.pfcConfidence !== "VERY_HIGH") continue;
    const bucket = resolveFiftyThirtyTwentyPfc(t.pfcPrimary, t.pfcDetailed);
    if (bucket) pfcMatches.push({ transactionId: t.id, bucket, categoryId: null });
  }
  if (pfcMatches.length > 0) {
    await dbInsertAiBucketMappings(env.DB_CORE, writerId, pfcMatches, "pfc");
    const pfcMappedIds = new Set(pfcMatches.map((m) => m.transactionId));
    for (const id of pfcMappedIds) ruleMappedIds.add(id);
    remaining = remaining.filter((t) => !pfcMappedIds.has(t.id));
  }

  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  const inserts: Array<{ transactionId: string; bucket: FiftyThirtyTwentyBucket; categoryId: string | null }> = [];
  if (remaining.length > 0 && !(await isAiOptedOut(writerId, env))) {
    const categories = await dbListFiftyThirtyTwentyCategories(env.DB_CORE, ownerId);

    // Negative cache (2026-07-10, categorize-shared.ts): exclude ids that
    // stayed below threshold on a recent pass BEFORE building this batch —
    // see the zero-based categorizer for the full rationale (household-view
    // amplification + why this is keyed on writerId, not ownerId).
    const stillFailing = await recentlyFailedMapIds(env, "fifty_thirty_twenty", writerId);
    const toAttempt = remaining.filter((t) => !stillFailing.has(t.id));

    const { results: mapped, aiRan, respondedIds } = await mapTransactionsToBuckets(
      env,
      toAttempt.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
      categories.map((c) => ({ id: c.id, bucket: c.bucket, name: c.name })),
    );

    for (const [txnId, r] of mapped) {
      if (r.bucket) inserts.push({ transactionId: txnId, bucket: r.bucket, categoryId: r.categoryId });
    }
    // Systemic-degradation signal (Gap 7): a sizeable pass where the model RAN
    // but NOTHING met the confidence threshold. Gated on aiRan so
    // budget-exhaustion and total batch failure (already logged as
    // budget_exhausted_skip / batch_failed) don't masquerade as degradation.
    // Grouped per method in Sentry. (No merchants.)
    if (aiRan && remaining.length >= 10 && inserts.length === 0) {
      log.error("ai_confidence_degradation", {
        userId: writerId, attempted: remaining.length,
        err: new Error("50/30/20 mapping pass wrote 0 mappings"),
        fingerprint: ["ai_confidence_degradation", "fifty_thirty_twenty"],
      });
    }
    // Only ids from a batch that actually ran are eligible for the negative
    // cache — a parse failure / thrown batch must never poison it.
    if (aiRan) {
      const newlyFailed = toAttempt
        .map((t) => t.id)
        .filter((id) => respondedIds.has(id) && !mapped.get(id)?.bucket);
      await recordFailedMapIds(env, "fifty_thirty_twenty", writerId, stillFailing, newlyFailed);
    }
    await dbInsertAiBucketMappings(env.DB_CORE, writerId, inserts);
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
