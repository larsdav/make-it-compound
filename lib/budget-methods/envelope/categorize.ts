/**
 * Envelope transaction→envelope mapping via Workers AI.
 *
 * Mapping is LAZY: the envelope dashboard read path calls
 * mapUnmappedTransactions for the current month's unmapped spend (capped),
 * persisting results as source='ai' rows. Manual user assignments
 * (dbUpsertEnvelopeMapping source='manual') always win — AI inserts use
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
  buildEnvelopeMappingPrompt,
  ENVELOPE_RESPONSE_FORMAT,
  type EnvelopePromptBucket,
  type EnvelopePromptTxn,
} from "@/lib/budget-methods/envelope/prompts";
import {
  dbInsertAiEnvelopeMappings,
  dbListEnvelopes,
  type EnvelopeTxnLite,
} from "@/lib/budget-methods/envelope/setup";

const log = logger.child({ module: "budget-methods.envelope.categorize" });

/** Below this the model's pick is discarded and the transaction stays
 *  unmapped for manual review. Tune from real usage; default 0.7. */
export const CONFIDENCE_THRESHOLD = 0.7;

const BATCH_SIZE = 20;
/** Per-call ceiling — the dashboard read path must never fan out into a
 *  first-link backfill's worth of model calls. */
const MAX_PER_CALL = 100;

export interface EnvelopeMappingResult {
  envelopeId: string | null;
  confidence: number;
}

/**
 * Why a confident-mapping pass produced what it did — lets the caller tell a
 * benign all-"none" batch (sparse envelopes that genuinely don't cover the
 * spend) from real model degradation (valid-id picks rejected only for low
 * confidence, or garbage ids). Counts only the transactions actually sent to
 * the model (after the MAX_PER_CALL cap). No merchant data — safe to log.
 */
export interface EnvelopeMappingStats {
  attempted: number;
  mapped: number;
  /** Model confidently abstained ("none"/empty id) — benign. */
  none: number;
  /** Valid envelope id, but confidence < threshold. */
  belowThreshold: number;
  /** Non-empty id that is neither "none" nor a real envelope. */
  invalidId: number;
  /** Model never returned this row at all. */
  missing: number;
}

type EnvelopeMiss = "none" | "belowThreshold" | "invalidId";

/** Classify a transaction the model did NOT confidently map. Called only in
 *  the miss branch, so a valid id here means it was rejected for low confidence. */
function classifyMiss(rawEnvelopeId: string | null, validIds: Set<string>): EnvelopeMiss {
  if (!rawEnvelopeId || rawEnvelopeId.trim().toLowerCase() === "none") return "none";
  if (!validIds.has(rawEnvelopeId)) return "invalidId";
  return "belowThreshold";
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Batch-map transactions against the user's active envelope list. Returns one
 * entry per input transaction; envelopeId is null when the model failed,
 * picked an unknown id, or confidence < CONFIDENCE_THRESHOLD.
 */
export async function mapTransactionsToEnvelopes(
  env: CompoundEnv,
  transactions: EnvelopePromptTxn[],
  envelopes: EnvelopePromptBucket[],
): Promise<{ results: Map<string, EnvelopeMappingResult>; aiRan: boolean; respondedIds: Set<string>; stats: EnvelopeMappingStats }> {
  // aiRan distinguishes "the model ran and produced a confident-free result"
  // (a real degradation signal) from "the model never ran" — budget exhausted
  // or every batch threw (already logged as batch_failed). The caller gates
  // the Gap-7 ai_confidence_degradation alert on it to avoid false positives.
  // respondedIds tracks WHICH ids belonged to a batch that returned a parseable
  // response — with parallel batches, aiRan=true only proves SOME batch ran, so
  // the negative-cache write must key off per-id membership, not the flag.
  const results = new Map<string, EnvelopeMappingResult>();
  const respondedIds = new Set<string>();
  for (const t of transactions) results.set(t.id, { envelopeId: null, confidence: 0 });
  const emptyStats: EnvelopeMappingStats = {
    attempted: 0, mapped: 0, none: 0, belowThreshold: 0, invalidId: 0, missing: 0,
  };
  if (transactions.length === 0 || envelopes.length === 0) {
    return { results, aiRan: false, respondedIds, stats: emptyStats };
  }

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return { results, aiRan: false, respondedIds, stats: emptyStats };
  }

  let aiRan = false;

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const validIds = new Set(envelopes.map((e) => e.id));
  // Why each attempted row was NOT confidently mapped — keyed by txn id so the
  // caller can distinguish a benign "none"-heavy batch from real degradation.
  const misses = new Map<string, EnvelopeMiss>();
  const batches = chunk(toMap, BATCH_SIZE);
  await recordAiCalls(env, batches.length);

  await Promise.all(batches.map(async (batch) => {
    try {
      const parsed = await runMappingBatch(env, {
        feature:        "envelope_mapping",
        prompt:         buildEnvelopeMappingPrompt(batch, envelopes),
        responseFormat: ENVELOPE_RESPONSE_FORMAT,
      });
      aiRan = true; // the model call returned (vs. threw / was skipped)
      for (const t of batch) respondedIds.add(t.id);

      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        const id = typeof r.id === "string" ? r.id : null;
        const envelopeId = typeof r.envelope_id === "string" ? r.envelope_id : null;
        const rawConf = typeof r.confidence === "number" ? r.confidence : 0;
        const confidence = Math.max(0, Math.min(1, rawConf));
        if (!id || !results.has(id)) continue;
        if (envelopeId && validIds.has(envelopeId) && confidence >= CONFIDENCE_THRESHOLD) {
          results.set(id, { envelopeId, confidence });
          misses.delete(id);
        } else {
          results.set(id, { envelopeId: null, confidence });
          misses.set(id, classifyMiss(envelopeId, validIds));
        }
      }
    } catch (err) {
      // No merchant names or raw model output in logs (financial PII) —
      // the error message carries a shape-only response descriptor.
      log.error("batch_failed", { size: batch.length, err });
    }
  }));

  const stats: EnvelopeMappingStats = {
    attempted: toMap.length, mapped: 0, none: 0, belowThreshold: 0, invalidId: 0, missing: 0,
  };
  for (const t of toMap) {
    if (results.get(t.id)?.envelopeId) { stats.mapped++; continue; }
    const miss = misses.get(t.id);
    if (miss) stats[miss]++;
    else stats.missing++; // model never returned this row
  }

  return { results, aiRan, respondedIds, stats };
}

/**
 * Map a user's unmapped current-month transactions and persist the confident
 * results as source='ai' rows. Returns how many mappings were written.
 * Best-effort: any failure leaves transactions unmapped for manual review.
 */
export async function mapUnmappedTransactions(
  env: CompoundEnv,
  ownerId: string,
  unmapped: EnvelopeTxnLite[],
  /** The user the transactions belong to — a household partner when their
   *  own-account spend is mapped into the OWNER's envelopes. Envelopes,
   *  rules/links, abstain list and goal/debt auto-apply stay owner-keyed; the
   *  mapping ROW, the AI opt-out check and the embedding namespace use writerId.
   *  Defaults to the owner. */
  writerId: string = ownerId,
): Promise<number> {
  if (unmapped.length === 0) return 0;
  const envelopes = await dbListEnvelopes(env.DB_CORE, ownerId);
  if (envelopes.length === 0) return 0;

  // Everything-stores (Amazon, eBay, …) and any merchant the user marked
  // "never auto-categorize" (migration 0105) are left for manual per-order
  // assignment — never sent to rules/links/AI. They stay in the review queue.
  const { autoMappable } = await partitionAbstained(env, ownerId, unmapped);
  if (autoMappable.length === 0) return 0;
  unmapped = autoMappable;

  // Deterministic merchant rules first (migration 0097) — replay of the
  // user's own past assignments. No model involved, so this runs even for
  // AI-opted-out users; only the remainder goes to the AI batch.
  const validTargets = new Set(envelopes.map((e) => e.id));
  const ruleMatches = await applyMappingRules(env, ownerId, "envelope", unmapped, validTargets, writerId);
  // Category links (migration 0098) — general where merchant rules are
  // specific, so they only claim what rules left over. Still deterministic,
  // still no model involved.
  const ruleMappedIds = new Set(ruleMatches.map((m) => m.transactionId));
  const linkMatches = await applyCategoryLinks(
    env, ownerId, "envelope", unmapped.filter((t) => !ruleMappedIds.has(t.id)), validTargets, writerId,
  );
  const deterministic = [...ruleMatches, ...linkMatches];
  await dbInsertAiEnvelopeMappings(
    env.DB_CORE, writerId,
    deterministic.map((m) => ({ transactionId: m.transactionId, envelopeId: m.targetId })),
    "rule",
  );
  for (const _m of deterministic) {
    trackEvent(env, "envelope.transaction_categorized", {
      user_id: writerId, source: "rule", confidence: null,
    });
  }
  for (const m of linkMatches) ruleMappedIds.add(m.transactionId);
  const remaining = unmapped.filter((t) => !ruleMappedIds.has(t.id));

  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  const inserts: Array<{ transactionId: string; envelopeId: string }> = [];
  if (remaining.length > 0 && !(await isAiOptedOut(writerId, env))) {
    // Negative cache (2026-07-10, categorize-shared.ts): exclude ids that
    // stayed below threshold on a recent pass BEFORE building this batch —
    // both household members' passes would otherwise re-hit the model for
    // the SAME stuck transaction on every dashboard view, and the AI Gateway
    // cache never helps since the unmapped batch (and so the prompt) shifts
    // on every pass. Keyed on writerId, not ownerId, so two members'
    // concurrent passes (Promise.all in the summary route) never race on the
    // same KV entry.
    const stillFailing = await recentlyFailedMapIds(env, "envelope", writerId);
    const toAttempt = remaining.filter((t) => !stillFailing.has(t.id));

    const { results: mapped, aiRan, respondedIds, stats } = await mapTransactionsToEnvelopes(
      env,
      toAttempt.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
      envelopes.map((e) => ({ id: e.id, name: e.name })),
    );

    for (const [txnId, r] of mapped) {
      if (r.envelopeId) inserts.push({ transactionId: txnId, envelopeId: r.envelopeId });
    }
    // Systemic-degradation signal (Gap 7): a sizeable pass where the model RAN
    // but mapped NOTHING points at the prompt/model failing wholesale. Gated on
    // aiRan so budget-exhaustion and total batch failure (already logged as
    // budget_exhausted_skip / batch_failed) don't masquerade as degradation.
    // Crucially we also require that the model TRIED to map — valid-id picks it
    // rejected only for low confidence, or garbage ids — rather than confidently
    // abstaining ("none"). A user with sparse envelopes legitimately produces an
    // all-"none" batch; that is NOT degradation and must stay quiet (it was the
    // false-positive firing this alert before 2026-06-22). Grouped per method in
    // Sentry. (Counts only — no merchant data.)
    const rejected = stats.belowThreshold + stats.invalidId;
    if (
      aiRan && stats.mapped === 0 && stats.attempted >= 10 &&
      rejected >= Math.ceil(stats.attempted / 2)
    ) {
      log.error("ai_confidence_degradation", {
        userId: writerId,
        attempted: stats.attempted,
        rejected,
        none: stats.none,
        belowThreshold: stats.belowThreshold,
        invalidId: stats.invalidId,
        missing: stats.missing,
        err: new Error("envelope mapping pass rejected every confident pick"),
        fingerprint: ["ai_confidence_degradation", "envelope"],
      });
    }
    // Only ids from a batch that actually ran are eligible for the negative
    // cache — a parse failure / thrown batch must never poison it.
    if (aiRan) {
      const newlyFailed = toAttempt
        .map((t) => t.id)
        .filter((id) => respondedIds.has(id) && !mapped.get(id)?.envelopeId);
      await recordFailedMapIds(env, "envelope", writerId, stillFailing, newlyFailed);
    }
    await dbInsertAiEnvelopeMappings(env.DB_CORE, writerId, inserts);
    for (const [, r] of mapped) {
      if (!r.envelopeId) continue;
      trackEvent(env, "envelope.transaction_categorized", {
        user_id: writerId, source: "ai", confidence: r.confidence,
      });
    }
  }

  // Bucket→target links (migration 0099): every mapping written above was
  // for a previously-UNMAPPED transaction → apply-only, no reversals.
  // Best-effort inside the helper; zero overhead when the user has no links.
  // Stays owner-keyed (targets are the owner's; applyBucketLink reads the txn
  // under the owner) → no-ops for a partner's own transactions in v1.
  await applyBucketLinksForNewMappings(env, env.DB_CORE, ownerId, "envelope", [
    ...deterministic.map((m) => ({ transactionId: m.transactionId, bucketId: m.targetId })),
    ...inserts.map((i) => ({ transactionId: i.transactionId, bucketId: i.envelopeId })),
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
