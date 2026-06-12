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
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { aiBudgetExhausted, recordAiCalls } from "@/lib/ai/budget";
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
// Same short-classification model the Plaid categorizer uses.
const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export interface EnvelopeMappingResult {
  envelopeId: string | null;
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
 * Batch-map transactions against the user's active envelope list. Returns one
 * entry per input transaction; envelopeId is null when the model failed,
 * picked an unknown id, or confidence < CONFIDENCE_THRESHOLD.
 */
export async function mapTransactionsToEnvelopes(
  env: CompoundEnv,
  transactions: EnvelopePromptTxn[],
  envelopes: EnvelopePromptBucket[],
): Promise<Map<string, EnvelopeMappingResult>> {
  const results = new Map<string, EnvelopeMappingResult>();
  for (const t of transactions) results.set(t.id, { envelopeId: null, confidence: 0 });
  if (transactions.length === 0 || envelopes.length === 0) return results;

  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    return results;
  }

  const toMap = transactions.slice(0, MAX_PER_CALL);
  const validIds = new Set(envelopes.map((e) => e.id));
  const batches = chunk(toMap, BATCH_SIZE);
  await recordAiCalls(env, batches.length);

  await Promise.all(batches.map(async (batch) => {
    try {
      const out = (await env.AI.run(MODEL, {
        messages:        [{ role: "user", content: buildEnvelopeMappingPrompt(batch, envelopes) }],
        max_tokens:      1400,
        response_format: ENVELOPE_RESPONSE_FORMAT,
      }, aiRunGatewayOpts("envelope_mapping", 60 * 60 * 24 * 7))) as ModelResponse;

      const parsed = tryExtractArray(out.response ?? "");
      if (!parsed) throw new Error("no parseable JSON in response");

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
export async function mapUnmappedTransactions(
  env: CompoundEnv,
  userId: string,
  unmapped: EnvelopeTxnLite[],
): Promise<number> {
  if (unmapped.length === 0) return 0;
  // AI opt-out (Privacy Policy §9) — transactions stay unmapped for manual review.
  if (await isAiOptedOut(userId, env)) return 0;
  const envelopes = await dbListEnvelopes(env.DB_CORE, userId);
  if (envelopes.length === 0) return 0;

  const mapped = await mapTransactionsToEnvelopes(
    env,
    unmapped.map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents })),
    envelopes.map((e) => ({ id: e.id, name: e.name })),
  );

  const inserts: Array<{ transactionId: string; envelopeId: string }> = [];
  for (const [txnId, r] of mapped) {
    if (r.envelopeId) inserts.push({ transactionId: txnId, envelopeId: r.envelopeId });
  }
  // Systemic-degradation signal (Gap 7): a sizeable pass where NOTHING met
  // the confidence threshold points at the prompt/model failing wholesale.
  // Grouped per method in Sentry. (No merchants — PII.)
  if (unmapped.length >= 10 && inserts.length === 0) {
    log.error("ai_confidence_degradation", {
      userId, attempted: unmapped.length,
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
