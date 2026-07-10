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
 *
 * Also home to the per-method NEGATIVE cache (2026-07-10): a transaction that
 * never clears the confidence threshold used to be resubmitted to the model
 * on every dashboard read forever (both household members' passes amplify
 * it), and — unlike the gateway cache above — that resubmission is always a
 * full cache MISS, because the unmapped batch shifts on every pass (a
 * different prompt hashes differently). recentlyFailedMapIds /
 * recordFailedMapIds give each of the four method mappers a short-TTL KV
 * record of ids that recently stayed below threshold, so a mapping pass can
 * exclude them from the batch instead of re-billing the model for a
 * known-stuck id. See the docblocks below for the full design.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { recordAiCalls } from "@/lib/ai/budget";
import { logger } from "@/lib/log";

const log = logger.child({ module: "budget-methods.categorize-shared" });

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

// ── Per-method mapping negative cache (2026-07-10) ──────────────────────────

/** TTL for the per-(method, writerId) "recently failed" negative cache. 48h:
 *  long enough that a transaction stuck below the confidence threshold isn't
 *  re-billed on every dashboard view, short enough that a genuine fix (a new
 *  category/bucket, a corrected merchant name) surfaces again within two days
 *  with no explicit bust. */
export const MAPFAIL_CACHE_TTL_SEC = 48 * 60 * 60;

function mapFailCacheKey(method: string, writerId: string): string {
  return `mapfail:${method}:${writerId}`;
}

/** KV reads/writes here fail open (never throw into a mapping pass) — worst
 *  case without KV is the pre-fix behavior of resubmitting every
 *  below-threshold transaction, never a blocked mapping pass. */
async function safeKvGet(env: CompoundEnv, key: string): Promise<string | null> {
  try {
    return (await env.KV_CACHE?.get(key)) ?? null;
  } catch (err) {
    log.warn("mapfail_cache_read_failed", { err });
    return null;
  }
}

async function safeKvPut(env: CompoundEnv, key: string, value: string): Promise<void> {
  try {
    await env.KV_CACHE?.put(key, value, { expirationTtl: MAPFAIL_CACHE_TTL_SEC });
  } catch (err) {
    log.warn("mapfail_cache_write_failed", { err });
  }
}

/**
 * Read the (method, writerId) negative cache of transaction ids that stayed
 * below the confidence threshold on a recent pass, pruning any expired
 * entries. Returns the still-valid id→expiry-epoch-ms map — callers filter
 * their unmapped set against its keys BEFORE building a batch (excluding ids
 * the model has already rejected recently) and pass the SAME map back into
 * recordFailedMapIds so an id this pass doesn't touch keeps its ORIGINAL
 * expiry instead of having its TTL silently extended forever.
 *
 * ONE KV read per mapping pass. Fails open (empty map) when KV is
 * unavailable or the stored entry is corrupt — worst case is the pre-fix
 * behavior of resubmitting every below-threshold transaction.
 *
 * A newly-created category/bucket does NOT explicitly bust this cache —
 * there's no cheap way to know a stuck id would resolve differently without
 * re-running it through the model, which is exactly what the cache exists to
 * avoid. It self-heals within MAPFAIL_CACHE_TTL_SEC (worst case a 48h delay
 * before the transaction is retried against the new target).
 *
 * A MANUAL assignment needs no bust either, for a different reason: it's
 * written straight into the mapping table by a separate code path, which
 * removes the id from the caller's `unmapped` set entirely on the next read
 * — this cache is never even consulted for an id that's already mapped, so
 * a stale negative-cache entry for it is simply never looked at again.
 */
export async function recentlyFailedMapIds(
  env: CompoundEnv,
  method: string,
  writerId: string,
): Promise<Map<string, number>> {
  const raw = await safeKvGet(env, mapFailCacheKey(method, writerId));
  if (!raw) return new Map();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const now = Date.now();
    const out = new Map<string, number>();
    for (const [id, expiry] of Object.entries(parsed)) {
      if (typeof expiry === "number" && expiry > now) out.set(id, expiry);
    }
    return out;
  } catch {
    return new Map(); // corrupt entry — treat as a cache miss, not a throw
  }
}

/**
 * Persist the (method, writerId) negative cache after a mapping pass:
 * `stillValid` (the map returned by recentlyFailedMapIds earlier in the SAME
 * pass) merged with `newlyFailed` ids stamped with a fresh
 * MAPFAIL_CACHE_TTL_SEC expiry.
 *
 * `newlyFailed` MUST contain only ids from a batch that actually ran and
 * returned a parseable response (gate this on the batch mapper's `aiRan`
 * flag) — never ids from a batch that threw / failed to parse, so a
 * transient model or network error can never wedge a transaction out of AI
 * mapping for 48h. An empty `newlyFailed` is a no-op — nothing new to
 * persist, and the stored entry (if any) is already current — so a healthy
 * pass with nothing newly stuck costs zero writes.
 *
 * At most ONE KV write per mapping pass (often zero — see above), so a full
 * mapping pass costs at most 2 extra KV ops total (the recentlyFailedMapIds
 * read + this write) on top of whatever D1/AI calls it already made.
 */
export async function recordFailedMapIds(
  env: CompoundEnv,
  method: string,
  writerId: string,
  stillValid: Map<string, number>,
  newlyFailed: string[],
): Promise<void> {
  if (newlyFailed.length === 0) return;
  const expiry = Date.now() + MAPFAIL_CACHE_TTL_SEC * 1000;
  const merged = new Map(stillValid);
  for (const id of newlyFailed) merged.set(id, expiry);
  await safeKvPut(env, mapFailCacheKey(method, writerId), JSON.stringify(Object.fromEntries(merged)));
}
