/**
 * Zero-based transaction→category mapping via Workers AI.
 *
 * Mapping is LAZY: the zero-based dashboard read path calls
 * mapUnmappedTransactions for the current month's unmapped spend (capped),
 * persisting results as source='ai' rows. Manual user assignments
 * (dbUpsertMapping source='manual') always win — AI inserts use
 * INSERT OR IGNORE and never overwrite an existing row.
 *
 * Confidence threshold is 0.7 (CLAUDE.md rule): below it the transaction is
 * left unmapped for manual review. Borderline-at-or-above rows are still
 * written as source='ai' so a coach can tell model-assigned from
 * user-confirmed.
 *
 * Cost guards mirror lib/ai/categorize.ts: the global daily AI budget
 * breaker, recordAiCalls per batch, and a per-call volume cap.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { applyMappingRules } from "@/lib/budget-methods/mapping-rules";
import { applyBucketLinksForNewMappings } from "@/lib/budget-methods/target-links";
import { applyCategoryLinks } from "@/lib/budget-methods/category-links";
import { partitionAbstained } from "@/lib/budget-methods/merchant-automap";
import { aiBudgetExhausted, recordAiCalls } from "@/lib/ai/budget";
import { runMappingBatch, recentlyFailedMapIds, recordFailedMapIds } from "@/lib/budget-methods/categorize-shared";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import {
  buildZeroBasedMappingPrompt,
  ZERO_BASED_RESPONSE_FORMAT,
  type ZeroBasedPromptCategory,
  type ZeroBasedPromptTxn,
} from "@/lib/budget-methods/zero-based/prompts";
import {
  dbInsertAiMappings,
  dbListZeroBasedCategories,
  type ZeroBasedTxnLite,
} from "@/lib/budget-methods/zero-based/setup";

const log = logger.child({ module: "budget-methods.zero-based.categorize" });

/** Below this the model's pick is discarded and the transaction stays
 *  unmapped for manual review. Tune from real usage; default 0.7. */
export const CONFIDENCE_THRESHOLD = 0.7;

const BATCH_SIZE = 20;
/** Per-call ceiling — the dashboard read path must never fan out into a
 *  first-link backfill's worth of model calls. */
const MAX_PER_CALL = 100;

export interface ZeroBasedMappingResult {
  categoryId: string | null;
  confidence: number;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Batch-map transactions against the user's zero-based category list.
 * Returns one entry per input transaction; categoryId is null when the model
 * failed, picked an unknown id, or confidence < CONFIDENCE_THRESHOLD.
 */
export async function mapTransactionsToCategories(
  env: CompoundEnv,
  transactions: ZeroBasedPromptTxn[],
  categories: ZeroBasedPromptCategory[],
): Promise<{ results: Map<string, ZeroBasedMappingResult>; aiRan: boolean; respondedIds: Set<string> }> {
  // aiRan distinguishes "the model ran and produced a confident-free result"
  // (a real degradation signal) from "the model never ran" — budget exhausted
  // or every batch threw (already logged as batch_failed). The caller gates
  // the Gap-7 ai_confidence_degradation alert on it to avoid false positives.
  // respondedIds tracks WHICH ids belonged to a batch that returned a parseable
  // response — with parallel batches, aiRan=true only proves SOME batch ran, so
  // the negative-cache write must key off per-id membership, not the flag.
  const results = new Map<string, ZeroBasedMappingResult>();
  const respondedIds = new Set<string>();
  for (const t of transactions) results.set(t.id, { categoryId: null, confidence: 0 });
  if (transactions.length === 0 || categories.length === 0) return { results, aiRan: false, respondedIds };

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return { results, aiRan: false, respondedIds };
  }

  let aiRan = false;

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const validIds = new Set(categories.map((c) => c.id));
  const batches = chunk(toMap, BATCH_SIZE);
  await recordAiCalls(env, batches.length);

  await Promise.all(batches.map(async (batch) => {
    try {
      const parsed = await runMappingBatch(env, {
        feature:        "zero_based_mapping",
        prompt:         buildZeroBasedMappingPrompt(batch, categories),
        responseFormat: ZERO_BASED_RESPONSE_FORMAT,
      });
      aiRan = true; // the model call returned (vs. threw / was skipped)
      for (const t of batch) respondedIds.add(t.id);

      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        const id = typeof r.id === "string" ? r.id : null;
        const categoryId = typeof r.category_id === "string" ? r.category_id : null;
        const rawConf = typeof r.confidence === "number" ? r.confidence : 0;
        const confidence = Math.max(0, Math.min(1, rawConf));
        if (!id || !results.has(id)) continue;
        if (categoryId && validIds.has(categoryId) && confidence >= CONFIDENCE_THRESHOLD) {
          results.set(id, { categoryId, confidence });
        } else {
          results.set(id, { categoryId: null, confidence });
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
export async function mapUnmappedTransactions(
  env: CompoundEnv,
  ownerId: string,
  unmapped: ZeroBasedTxnLite[],
  /** The user the transactions belong to — a household partner when their
   *  own-account spend is mapped into the OWNER's buckets. Buckets, learned
   *  rules/links, the abstain list and goal/debt auto-apply stay owner-keyed;
   *  the mapping ROW, the AI opt-out check (the partner's consent governs their
   *  own transactions) and the embedding namespace use writerId. Defaults to
   *  the owner, so solo users / owners are unchanged. */
  writerId: string = ownerId,
): Promise<number> {
  if (unmapped.length === 0) return 0;
  const categories = await dbListZeroBasedCategories(env.DB_CORE, ownerId);
  if (categories.length === 0) return 0;

  // Everything-stores (Amazon, eBay, …) and any merchant the user marked
  // "never auto-categorize" (migration 0105) are left for manual per-order
  // assignment — never sent to rules/links/AI. They stay in the review queue.
  const { autoMappable } = await partitionAbstained(env, ownerId, unmapped);
  if (autoMappable.length === 0) return 0;
  unmapped = autoMappable;

  // Deterministic merchant rules first (migration 0097) — replay of the
  // user's own past assignments. No model involved, so this runs even for
  // AI-opted-out users; only the remainder goes to the AI batch.
  const validTargets = new Set(categories.map((c) => c.id));
  const ruleMatches = await applyMappingRules(env, ownerId, "zero_based", unmapped, validTargets, writerId);
  // Category links (migration 0098) — general where merchant rules are
  // specific, so they only claim what rules left over.
  const ruleMappedIds = new Set(ruleMatches.map((m) => m.transactionId));
  const linkMatches = await applyCategoryLinks(
    env, ownerId, "zero_based", unmapped.filter((t) => !ruleMappedIds.has(t.id)), validTargets, writerId,
  );
  const deterministic = [...ruleMatches, ...linkMatches];
  await dbInsertAiMappings(
    env.DB_CORE, writerId,
    deterministic.map((m) => ({ transactionId: m.transactionId, categoryId: m.targetId })),
    "rule",
  );
  for (const _m of deterministic) {
    trackEvent(env, "zero_based.transaction_categorized", {
      user_id: writerId, source: "rule", confidence: null,
    });
  }
  for (const m of linkMatches) ruleMappedIds.add(m.transactionId);
  const remaining = unmapped.filter((t) => !ruleMappedIds.has(t.id));

  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  const inserts: Array<{ transactionId: string; categoryId: string }> = [];
  if (remaining.length > 0 && !(await isAiOptedOut(writerId, env))) {
    // Negative cache (2026-07-10, categorize-shared.ts): exclude ids that
    // stayed below threshold on a recent pass BEFORE building this batch —
    // otherwise a stuck transaction is resubmitted to the model on every
    // dashboard view (both household members' passes amplify it), and the
    // AI Gateway cache never helps because the unmapped batch (and so the
    // prompt) shifts on every pass. Keyed on writerId (not ownerId) so two
    // household members' concurrent passes (Promise.all in the summary
    // route) never race on the same KV entry.
    const stillFailing = await recentlyFailedMapIds(env, "zero_based", writerId);
    const toAttempt = remaining.filter((t) => !stillFailing.has(t.id));

    const { results: mapped, aiRan, respondedIds } = await mapTransactionsToCategories(
      env,
      toAttempt.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
      categories.map((c) => ({ id: c.id, name: c.name, group: c.categoryGroup })),
    );

    for (const [txnId, r] of mapped) {
      if (r.categoryId) inserts.push({ transactionId: txnId, categoryId: r.categoryId });
    }
    // Systemic-degradation signal (Gap 7): a sizeable pass where the model RAN
    // but NOTHING met the confidence threshold points at the prompt/model
    // failing wholesale, not at individual hard transactions. Gated on aiRan so
    // budget-exhaustion and total batch failure (already logged as
    // budget_exhausted_skip / batch_failed) don't masquerade as degradation.
    // Grouped per method in Sentry so a per-method prompt regression is visible.
    if (aiRan && remaining.length >= 10 && inserts.length === 0) {
      log.error("ai_confidence_degradation", {
        userId: writerId, attempted: remaining.length,
        err: new Error("zero-based mapping pass wrote 0 mappings"),
        fingerprint: ["ai_confidence_degradation", "zero_based"],
      });
    }
    // Only ids from a batch that actually ran are eligible for the negative
    // cache — a parse failure / thrown batch must never poison it (never
    // wedge a transaction out of AI mapping over a transient error).
    if (aiRan) {
      const newlyFailed = toAttempt
        .map((t) => t.id)
        .filter((id) => respondedIds.has(id) && !mapped.get(id)?.categoryId);
      await recordFailedMapIds(env, "zero_based", writerId, stillFailing, newlyFailed);
    }
    await dbInsertAiMappings(env.DB_CORE, writerId, inserts);
    for (const [, r] of mapped) {
      if (!r.categoryId) continue;
      trackEvent(env, "zero_based.transaction_categorized", {
        user_id: writerId, source: "ai", confidence: r.confidence,
      });
    }
  }

  // Bucket→target links (migration 0099): every mapping written above was
  // for a previously-UNMAPPED transaction → apply-only, no reversals.
  // Best-effort inside the helper; zero overhead when the user has no links.
  // Stays owner-keyed: the goal/debt targets are the owner's and applyBucketLink
  // reads the txn under the owner, so this no-ops for a partner's own
  // transactions in v1 (the bucket spend still counts).
  await applyBucketLinksForNewMappings(env, env.DB_CORE, ownerId, "zero_based", [
    ...deterministic.map((m) => ({ transactionId: m.transactionId, bucketId: m.targetId })),
    ...inserts.map((i) => ({ transactionId: i.transactionId, bucketId: i.categoryId })),
  ]);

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

/**
 * Single-transaction convenience: manual override first, then AI. Returns the
 * resolved category_id or null (left for the user to categorize).
 */
export async function mapTransactionToCategory(
  env: CompoundEnv,
  userId: string,
  transaction: ZeroBasedPromptTxn,
): Promise<string | null> {
  const existing = await env.DB_CORE
    .prepare(
      `SELECT category_id FROM zero_based_transaction_mappings
       WHERE user_id = ? AND transaction_id = ? LIMIT 1`,
    )
    .bind(userId, transaction.id)
    .first<{ category_id: string }>();
  if (existing) return existing.category_id;

  const written = await mapUnmappedTransactions(env, userId, [
    { ...transaction, merchant: transaction.merchant, date: "" },
  ]);
  if (written === 0) return null;
  const row = await env.DB_CORE
    .prepare(
      `SELECT category_id FROM zero_based_transaction_mappings
       WHERE user_id = ? AND transaction_id = ? LIMIT 1`,
    )
    .bind(userId, transaction.id)
    .first<{ category_id: string }>();
  return row?.category_id ?? null;
}
