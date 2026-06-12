/**
 * Shared model-call + response-parsing infrastructure for the per-method
 * transaction-mapping categorizers (zero-based, 50/30/20, envelope, custom).
 *
 * PROMPTS stay versioned per method (CLAUDE.md rule — one template file per
 * method, never a mega-prompt); what lives here is the method-agnostic
 * transport: running the batch against Workers AI through the gateway and
 * extracting the result array from whatever shape the model/runtime returns.
 *
 * Why the cache-skipping retry exists (2026-06-12 envelope incident): the
 * gateway caches responses for MAPPING_CACHE_TTL_SEC keyed on the prompt.
 * The lazy mapping pass rebuilds the SAME prompt on every dashboard load
 * (same unmapped transactions, same buckets), so one truncated/malformed
 * model response gets cached and replayed verbatim for the full TTL — the
 * batch is wedged for a week and the user's transactions never map. On a
 * parse failure we retry the batch once with the cache bypassed; only the
 * retry is charged against the AI budget on top of the caller's per-batch
 * recordAiCalls.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { recordAiCalls } from "@/lib/ai/budget";

// Same short-classification model the Plaid categorizer uses.
export const MAPPING_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

/** Gateway cache TTL for mapping batches — long because the same
 *  prompt (same unmapped txns + buckets) recurs across dashboard loads. */
export const MAPPING_CACHE_TTL_SEC = 60 * 60 * 24 * 7;

/** Output budget per 20-row batch. Mapping rows are UUID-dense (a
 *  transaction UUID + a bucket/category UUID per row ≈ 60+ tokens), so a
 *  20-row batch can legitimately need ~1,300 tokens — the previous 1,400
 *  cap left no headroom and truncated real responses (the unparseable
 *  output behind the 2026-06-12 envelope incident). Billing is per
 *  generated token, so the higher cap costs nothing on well-formed
 *  responses. */
export const MAPPING_MAX_TOKENS = 2400;

interface ModelResponse {
  response?: string | unknown[] | Record<string, unknown>;
}

function extractFromObject(raw: Record<string, unknown>): unknown[] | null {
  for (const key of ["results", "result", "output", "response", "data", "items", "mappings"] as const) {
    const v = raw[key];
    if (Array.isArray(v)) return v;
  }
  // The model sometimes returns ONE mapping object instead of a one-element
  // array — recognizable by the `id` string every mapping schema requires.
  if (typeof raw.id === "string") return [raw];
  // Or an object-of-objects keyed by index/transaction id.
  const values = Object.values(raw);
  if (values.length > 0 && values.every((v) => v !== null && typeof v === "object" && !Array.isArray(v))) {
    return values;
  }
  return null;
}

function extractFromString(raw: string): unknown[] | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try { return JSON.parse(trimmed) as unknown[]; } catch { /* fall through */ }
  }
  const m = raw.match(/\[[\s\S]*\]/);
  if (m) {
    try { return JSON.parse(m[0]) as unknown[]; } catch { /* fall through */ }
  }
  // Line-delimited objects — also salvages the leading rows of an array the
  // model truncated mid-row (same fallback as lib/ai/categorize.ts).
  const objects: unknown[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const o = line.trim().replace(/,$/, "");
    if (o.startsWith("{") && o.endsWith("}")) {
      try { objects.push(JSON.parse(o)); } catch { /* skip */ }
    }
  }
  return objects.length > 0 ? objects : null;
}

/**
 * Extract the mapping-result array from a model response. Workers AI may
 * return `response` as a parsed array, a parsed object wrapping the array,
 * or a raw string. Returns null when nothing array-like can be recovered.
 */
export function tryExtractMappingArray(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") return extractFromObject(raw as Record<string, unknown>);
  if (typeof raw === "string") return extractFromString(raw);
  return null;
}

/** One-line response descriptor for error messages — shape only, never
 *  content (model output is financial PII). */
function describeResponse(raw: unknown): string {
  if (typeof raw === "string") return `string len=${raw.length}`;
  if (Array.isArray(raw)) return `array len=${raw.length}`;
  if (raw && typeof raw === "object") return `object keys=${Object.keys(raw).length}`;
  return typeof raw;
}

/**
 * Run one mapping batch through the gateway and return the parsed result
 * array. On an unparseable response, retries ONCE with the gateway cache
 * bypassed (see module doc) before throwing.
 */
export async function runMappingBatch(
  env: CompoundEnv,
  opts: { feature: string; prompt: string; responseFormat: unknown },
): Promise<unknown[]> {
  const run = async (cacheTtlSec: number): Promise<unknown> => {
    const out = (await env.AI.run(MAPPING_MODEL, {
      messages:        [{ role: "user", content: opts.prompt }],
      max_tokens:      MAPPING_MAX_TOKENS,
      response_format: opts.responseFormat,
    }, aiRunGatewayOpts(opts.feature, cacheTtlSec))) as ModelResponse;
    return out.response ?? "";
  };

  let raw = await run(MAPPING_CACHE_TTL_SEC);
  let parsed = tryExtractMappingArray(raw);
  if (!parsed) {
    // Bad response may be a poisoned cache entry — retry uncached. The
    // caller pre-recorded one call per batch; charge the extra one here.
    await recordAiCalls(env, 1);
    raw = await run(0);
    parsed = tryExtractMappingArray(raw);
  }
  if (!parsed) {
    throw new Error(`no parseable JSON in response (${describeResponse(raw)}, after uncached retry)`);
  }
  return parsed;
}
