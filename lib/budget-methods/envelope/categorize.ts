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
import { runMappingBatch } from "@/lib/budget-methods/categorize-shared";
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
): Promise<{ results: Map<string, EnvelopeMappingResult>; aiRan: boolean }> {
  // aiRan distinguishes "the model ran and produced a confident-free result"
  // (a real degradation signal) from "the model never ran" — budget exhausted
  // or every batch threw (already logged as batch_failed). The caller gates
  // the Gap-7 ai_confidence_degradation alert on it to avoid false positives.
  const results = new Map<string, EnvelopeMappingResult>();
  for (const t of transactions) results.set(t.id, { envelopeId: null, confidence: 0 });
  if (transactions.length === 0 || envelopes.length === 0) return { results, aiRan: false };

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return { results, aiRan: false };
  }

  let aiRan = false;

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const validIds = new Set(envelopes.map((e) => e.id));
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
        } else {
          results.set(id, { envelopeId: null, confidence });
        }
      }
    } catch (err) {
      // No merchant names or raw model output in logs (financial PII) —
      // the error message carries a shape-only response descriptor.
      log.error("batch_failed", { size: batch.length, err });
    }
  }));

  return { results, aiRan };
}

/**
 * Map a user's unmapped current-month transactions and persist the confident
 * results as source='ai' rows. Returns how many mappings were written.
 * Best-effort: any failure leaves transactions unmapped for manual review.
 */
export async function mapUnmappedTransactions(
  env: CompoundEnv,
  userId: string,
  unmapped: EnvelopeTxnLite[],
): Promise<number> {
  if (unmapped.length === 0) return 0;
  const envelopes = await dbListEnvelopes(env.DB_CORE, userId);
  if (envelopes.length === 0) return 0;

  // Everything-stores (Amazon, eBay, …) and any merchant the user marked
  // "never auto-categorize" (migration 0105) are left for manual per-order
  // assignment — never sent to rules/links/AI. They stay in the review queue.
  const { autoMappable } = await partitionAbstained(env, userId, unmapped);
  if (autoMappable.length === 0) return 0;
  unmapped = autoMappable;

  // Deterministic merchant rules first (migration 0097) — replay of the
  // user's own past assignments. No model involved, so this runs even for
  // AI-opted-out users; only the remainder goes to the AI batch.
  const validTargets = new Set(envelopes.map((e) => e.id));
  const ruleMatches = await applyMappingRules(env, userId, "envelope", unmapped, validTargets);
  // Category links (migration 0098) — general where merchant rules are
  // specific, so they only claim what rules left over. Still deterministic,
  // still no model involved.
  const ruleMappedIds = new Set(ruleMatches.map((m) => m.transactionId));
  const linkMatches = await applyCategoryLinks(
    env, userId, "envelope", unmapped.filter((t) => !ruleMappedIds.has(t.id)), validTargets,
  );
  const deterministic = [...ruleMatches, ...linkMatches];
  await dbInsertAiEnvelopeMappings(
    env.DB_CORE, userId,
    deterministic.map((m) => ({ transactionId: m.transactionId, envelopeId: m.targetId })),
    "rule",
  );
  for (const _m of deterministic) {
    trackEvent(env, "envelope.transaction_categorized", {
      user_id: userId, source: "rule", confidence: null,
    });
  }
  for (const m of linkMatches) ruleMappedIds.add(m.transactionId);
  const remaining = unmapped.filter((t) => !ruleMappedIds.has(t.id));

  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  const inserts: Array<{ transactionId: string; envelopeId: string }> = [];
  if (remaining.length > 0 && !(await isAiOptedOut(userId, env))) {
    const { results: mapped, aiRan } = await mapTransactionsToEnvelopes(
      env,
      remaining.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
      envelopes.map((e) => ({ id: e.id, name: e.name })),
    );

    for (const [txnId, r] of mapped) {
      if (r.envelopeId) inserts.push({ transactionId: txnId, envelopeId: r.envelopeId });
    }
    // Systemic-degradation signal (Gap 7): a sizeable pass where the model RAN
    // but NOTHING met the confidence threshold points at the prompt/model
    // failing wholesale. Gated on aiRan so budget-exhaustion and total batch
    // failure (already logged as budget_exhausted_skip / batch_failed) don't
    // masquerade as degradation. Grouped per method in Sentry. (No merchants — PII.)
    if (aiRan && remaining.length >= 10 && inserts.length === 0) {
      log.error("ai_confidence_degradation", {
        userId, attempted: remaining.length,
        err: new Error("envelope mapping pass wrote 0 mappings"),
        fingerprint: ["ai_confidence_degradation", "envelope"],
      });
    }
    await dbInsertAiEnvelopeMappings(env.DB_CORE, userId, inserts);
    for (const [, r] of mapped) {
      if (!r.envelopeId) continue;
      trackEvent(env, "envelope.transaction_categorized", {
        user_id: userId, source: "ai", confidence: r.confidence,
      });
    }
  }

  // Bucket→target links (migration 0099): every mapping written above was
  // for a previously-UNMAPPED transaction → apply-only, no reversals.
  // Best-effort inside the helper; zero overhead when the user has no links.
  await applyBucketLinksForNewMappings(env, env.DB_CORE, userId, "envelope", [
    ...deterministic.map((m) => ({ transactionId: m.transactionId, bucketId: m.targetId })),
    ...inserts.map((i) => ({ transactionId: i.transactionId, bucketId: i.envelopeId })),
  ]);

  const writtenIds = [...ruleMappedIds, ...inserts.map((i) => i.transactionId)];
  if (writtenIds.length > 0) {
    // Re-stamp semantic-search metadata for the newly mapped rows
    // (best-effort — never blocks the mapping pass).
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) =>
        refreshTransactionEmbeddings(env, userId, writtenIds))
      .catch(() => { /* covered by the nightly backfill */ });
  }
  return writtenIds.length;
}
