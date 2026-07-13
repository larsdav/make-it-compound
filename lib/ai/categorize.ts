/**
 * Workers AI transaction categorization.
 *
 * Runs in the Plaid Queue consumer worker AFTER signature validation and
 * BEFORE the D1 upsert. The caller passes in the user's actual categories
 * (their `categories` table rows) so the AI picks from the *user's* set —
 * not a hardcoded list — which lets us populate `transactions.category_id`
 * with a real FK after this returns.
 *
 * Plaid's `personal_finance_category.primary` is also passed in as
 * `plaid_category_hint` to anchor the model on small batches.
 *
 * Privacy: financial transaction data stays inside Cloudflare's network —
 * Workers AI does not log requests by default.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { aiBudgetExhausted, recordAiCalls } from "./budget";
import { isCredibleMerchantCleanup } from "@/lib/merchants/clean-name-guard";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.categorize" });

export type AiConfidence = "high" | "medium" | "low";

export interface CategorizationInput {
  plaid_transaction_id: string;
  merchant_name:        string;
  amount:               number;
  /** Plaid's `personal_finance_category.primary` if available. Boosts accuracy. */
  plaid_category_hint?: string;
}

export interface CategorizationResult {
  /** One of the names in the user's `categories` table, or null if AI failed. */
  category:     string | null;
  /** Clean, human-readable merchant name. */
  merchantName: string;
  confidence:   AiConfidence;
}

/**
 * Few-shot example. Anchors the model on this specific user's preferred
 * merchant→category mappings — derived from their own past corrections
 * (category_rules). Five examples is the sweet spot for a 3B model:
 * enough to shape behaviour without dominating the prompt budget.
 */
export interface CategorizationExample {
  merchant: string;
  category: string;
}

const BATCH_SIZE = 20;
const MAX_EXAMPLES = 5;
/**
 * Per-call ceiling on transactions sent to the model. A first Plaid link
 * pulls 24 months of history — a heavy spender can be 2,000+ novel
 * transactions = 100 model calls in one sync, with no natural throttle
 * (batches run in parallel). Cap the AI'd set to the most recent N; the
 * older tail is left uncategorized (category_id NULL) and can be picked up
 * by rules or lazily on view. Year-old coffee purchases rarely need AI.
 * Override with AI_CATEGORIZE_MAX_PER_SYNC.
 */
const DEFAULT_MAX_PER_SYNC = 400;
// Bumped from llama-3.2-3b-instruct → 3.1-8b-instruct-fast: same Workers
// AI binding, ~3-4× the parameter count, similar latency (the -fast
// variant uses speculative decoding), measurably better on the
// "merchant → user category" mapping in ad-hoc benchmarks. The 8B-fast
// is the standard model used elsewhere in the codebase for short
// classification + summarization tasks (see docs/ai-usage.md).
const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

/**
 * Guided-JSON schema passed as `response_format` so Workers AI constrains
 * decoding to a valid array of result objects. This is what fixes the
 * "no parseable JSON in response" batch failures: previously the model
 * could (a) emit a markdown/prose preamble or (b) run past `max_tokens`
 * and leave a truncated array with no closing `]`, both of which defeated
 * the string-scraping fallbacks in `tryExtractJsonArray`. With the schema,
 * `out.response` comes back already parsed into this shape.
 */
const RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id:         { type: "string" },
        category:   { type: "string" },
        merchant:   { type: "string" },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
      },
      required: ["id", "category", "merchant", "confidence"],
    },
  },
} as const;

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function buildPrompt(
  batch:           CategorizationInput[],
  validCategories: string[],
  examples:        CategorizationExample[],
): string {
  const cats = validCategories.join(", ");
  const lines = batch.map((t) => {
    const hint = t.plaid_category_hint ? ` [plaid:${t.plaid_category_hint}]` : "";
    // Preserve the SIGN. Plaid sends positive for outflows (spend) and
    // negative for inflows (income, refunds). Stripping with Math.abs
    // hid the single most important categorization signal from the
    // model — a "-$2,000 ACH EMPLOYER" looked identical to a "+$2,000
    // outgoing wire". Negative is rendered as "-$X" so the model sees
    // it as a money-in event.
    const sign = t.amount < 0 ? "-" : "";
    const amt  = `${sign}$${Math.abs(t.amount).toFixed(2)}`;
    return `${t.plaid_transaction_id}|${t.merchant_name}|${amt}${hint}`;
  }).join("\n");

  // Few-shot block — only included when the user has past corrections.
  // Kept small (≤5 examples) so the prompt budget stays compact on a 3B
  // model. Each line follows the same schema the model is asked to emit.
  const examplesBlock = examples.length === 0 ? "" : `
Examples from this user's previous corrections (mimic these mappings):
${examples.slice(0, MAX_EXAMPLES).map((e) => `${e.merchant} → ${e.category}`).join("\n")}

`;

  // The decode is constrained server-side by RESPONSE_FORMAT (guided JSON),
  // so the model can't emit prose or a truncated-unparseable array. We still
  // describe the shape here to anchor the *content* (exact category names,
  // short merchant strings) — the schema only guarantees the structure.
  return `Categorize each transaction below. Use ONLY these category names: ${cats}.
${examplesBlock}
For each transaction, output one JSON object on one line of the form:
{"id":"<id>","category":"<exact name from the list>","merchant":"<short merchant name>","confidence":"high|medium|low"}

Wrap the whole output in a JSON array. No prose, no markdown, no preamble.

Transactions (id|merchant|amount[hint]):
${lines}`;
}

interface ModelResponse {
  // Workers AI returns this as a string normally, but the runtime may
  // pre-parse it into an array/object when the model output is clearly
  // JSON. Both shapes must be handled.
  response?: string | unknown[] | Record<string, unknown>;
}

/** Workers AI sometimes pre-parses model JSON. If `raw` is an object,
 *  look for an array under one of the keys the model commonly uses. */
function extractArrayFromObject(raw: object): unknown[] | null {
  for (const key of ["results", "output", "response", "data"] as const) {
    const v = (raw as Record<string, unknown>)[key];
    if (Array.isArray(v)) return v;
  }
  return null;
}

/** Try to parse a JSON array out of a raw string response. Tries three
 *  shapes in order: bare array, embedded `[...]`, line-delimited objects. */
function extractArrayFromString(raw: string): unknown[] | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try { return JSON.parse(trimmed) as unknown[]; } catch { /* fall through */ }
  }
  const m = raw.match(/\[[\s\S]*\]/);
  if (m) {
    try { return JSON.parse(m[0]) as unknown[]; } catch { /* fall through */ }
  }
  const objects: unknown[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const o = line.trim();
    if (o.startsWith("{") && o.endsWith("}")) {
      try { objects.push(JSON.parse(o)); } catch { /* skip */ }
    }
  }
  return objects.length > 0 ? objects : null;
}

function tryExtractJsonArray(raw: unknown): unknown[] | null {
  if (Array.isArray(raw))                       return raw;
  if (raw && typeof raw === "object")           return extractArrayFromObject(raw);
  if (typeof raw === "string")                  return extractArrayFromString(raw);
  return null;
}

function normalizeCategory(raw: string, validSet: Set<string>): string | null {
  if (!raw) return null;
  const direct = validSet.has(raw) ? raw : null;
  if (direct) return direct;
  // Case-insensitive fallback.
  const lower = raw.toLowerCase();
  for (const v of validSet) if (v.toLowerCase() === lower) return v;
  return null;
}

/**
 * Batch-categorize Plaid transactions against the user's category list.
 * Returns null `category` per row when the model fails — the caller can
 * decide to leave `category_id` NULL rather than mis-categorizing.
 */
export async function categorizePlaidTransactions(
  transactions:    CategorizationInput[],
  validCategories: string[],
  env:             CompoundEnv,
  examples:        CategorizationExample[] = [],
): Promise<Map<string, CategorizationResult>> {
  const results = new Map<string, CategorizationResult>();
  if (transactions.length === 0 || validCategories.length === 0) return results;

  // Cost guard 1 — global daily AI-call breaker. When the day's ceiling is
  // hit, skip categorization entirely: every row falls through to the
  // null-category fallback below (uncategorized in the UI), rules + PFC still
  // applied upstream. Degrades gracefully instead of burning budget.
  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip", { skipped: transactions.length });
    for (const t of transactions) {
      results.set(t.plaid_transaction_id, { category: null, merchantName: t.merchant_name, confidence: "low" });
    }
    return results;
  }

  // Cost guard 2 — per-sync volume cap. Categorize at most N transactions
  // with AI (caller passes recent-first); the older tail is left
  // uncategorized so a 24-month first-link backfill can't fan out into
  // hundreds of model calls in one sync.
  const maxPerSync = (() => {
    const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.AI_CATEGORIZE_MAX_PER_SYNC;
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_PER_SYNC;
  })();
  let toCategorize = transactions;
  if (transactions.length > maxPerSync) {
    toCategorize = transactions.slice(0, maxPerSync);
    log.info("per_sync_cap_applied", { total: transactions.length, aiCategorized: maxPerSync });
    for (const t of transactions.slice(maxPerSync)) {
      results.set(t.plaid_transaction_id, { category: null, merchantName: t.merchant_name, confidence: "low" });
    }
  }

  const validSet = new Set(validCategories);
  // Drop any few-shot example whose category is no longer in the user's
  // category list — happens if they renamed/archived a category after
  // creating the rule.
  const safeExamples = examples.filter((e) => validSet.has(e.category));
  const batches = chunk(toCategorize, BATCH_SIZE);

  // Record the projected model-call count (one per batch) against the daily
  // budget before fanning out, so a burst of concurrent syncs converges on
  // the cap rather than all reading a stale pre-burst counter.
  await recordAiCalls(env, batches.length);

  // Process batches in parallel. Workers AI handles concurrent calls
  // cheerfully and Cloudflare's outbound HTTP fanout cost is the same;
  // serial awaiting was just dead latency. For a user with 200 truly
  // novel transactions (10 batches), this drops sync wall time by ~9×.
  await Promise.all(batches.map((batch) => runBatch(batch, validCategories, safeExamples, validSet, env, results)));

  return results;
}

/**
 * Run one batch, write the parsed results into the shared `results` map,
 * and fill in null-category fallbacks for any rows the model dropped.
 * Errors are caught and logged — the caller never throws on batch
 * failure, just falls back to uncategorized for those rows.
 */
async function runBatch(
  batch:           CategorizationInput[],
  validCategories: string[],
  safeExamples:    CategorizationExample[],
  validSet:        Set<string>,
  env:             CompoundEnv,
  results:         Map<string, CategorizationResult>,
): Promise<void> {
  let rawResponse: ModelResponse["response"] = "";
  try {
    const prompt = buildPrompt(batch, validCategories, safeExamples);
    const run = async (cacheTtlSec: number): Promise<ModelResponse["response"]> => {
      const out = (await env.AI.run(MODEL, {
        messages:        [{ role: "user", content: prompt }],
        // A full BATCH_SIZE batch is ~20 objects × ~40-60 tokens ≈ 1,000-1,200
        // tokens of JSON; the old 600 cap truncated mid-array and produced the
        // "no parseable JSON" failures. 1,400 leaves headroom for the longest batch.
        max_tokens:      1400,
        response_format: RESPONSE_FORMAT,
      }, aiRunGatewayOpts("categorize", cacheTtlSec))) as ModelResponse;
      return out.response ?? "";
    };

    rawResponse = await run(60 * 60 * 24 * 7);
    let parsed = tryExtractJsonArray(rawResponse);
    if (!parsed) {
      // An empty/truncated response (Workers AI hiccup) or a poisoned gateway
      // cache entry both surface here. Retry ONCE with the cache bypassed
      // before giving up — parity with runMappingBatch in
      // lib/budget-methods/categorize-shared.ts. The caller pre-recorded one
      // call per batch; charge the extra retry call here.
      await recordAiCalls(env, 1);
      rawResponse = await run(0);
      parsed = tryExtractJsonArray(rawResponse);
    }
    if (!parsed) throw new Error("no parseable JSON in response");

    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const id   = typeof r.id   === "string" ? r.id   : null;
      const cat  = typeof r.category === "string" ? r.category : "";
      const merc = typeof r.merchant === "string" ? r.merchant
                 : typeof r.merchantName === "string" ? r.merchantName : "";
      const conf = (["high", "medium", "low"] as const).includes(r.confidence as AiConfidence)
        ? (r.confidence as AiConfidence) : "low";
      if (!id) continue;
      const normalized = normalizeCategory(cat, validSet);
      // The model's "cleaned" merchant string becomes
      // merchant_name_normalized — the display name every surface prefers —
      // so it must survive the credibility guard: accepted only when it
      // aligns to the raw descriptor at a token boundary, otherwise the raw
      // name is kept (the "WCI*ACESOLIDWASTE" → "Idwaste" hallucination,
      // 2026-07-13; see lib/merchants/clean-name-guard.ts).
      const raw = batch.find((b) => b.plaid_transaction_id === id)?.merchant_name ?? "";
      const merchantName = merc && isCredibleMerchantCleanup(raw, merc) ? merc : raw;
      results.set(id, {
        category:     normalized,
        merchantName,
        confidence:   normalized ? conf : "low",
      });
    }
  } catch (err) {
    // Do NOT log merchant names or the raw model response — both echo real
    // merchant strings (financial PII) into Worker logs. Size + the parse
    // error name is enough to triage a malformed-JSON batch.
    //
    // WARN, not ERROR: a failed batch is a designed, fully-handled
    // degradation — the rows below fall back to category=null (uncategorized,
    // later picked up by rules / lazy recategorization), the sync continues,
    // and we already retried uncached above. error-level forwards to Sentry as
    // an Issue (lib/log.ts), which turned this transient Workers AI hiccup into
    // recurring noise; warn keeps it in `wrangler tail` without an Issue. The
    // plaid.categorize.* metrics track AI coverage if the rate needs watching.
    log.warn("batch_failed", {
      size: batch.length,
      rawLength: typeof rawResponse === "string" ? rawResponse.length : undefined,
      err,
    });
  }

  // Defensive: any rows the model dropped get a null-category fallback
  // so the caller writes category_id NULL (uncategorized) rather than a
  // bogus default.
  for (const t of batch) {
    if (!results.has(t.plaid_transaction_id)) {
      results.set(t.plaid_transaction_id, {
        category:     null,
        merchantName: t.merchant_name,
        confidence:   "low",
      });
    }
  }
}
