/**
 * Short-TTL cache for AVM address estimates (audit 2026-07-10, cost bug).
 *
 * The "preview, then commit" flows — `previewHomeValue` → `addHomeWithValue` /
 * `linkHomeValue` (web Server Actions, app/(app)/_actions/home-value.ts) and
 * their REST mirrors (`POST /api/home-value/estimate` →
 * `POST /api/accounts/[id]/home-value`) — were each independently calling
 * `getHomeValueProvider().estimateByAddress()` for the IDENTICAL address
 * seconds apart. Every call bills a provider lookup (RentCast:
 * ~`HOME_VALUE_COST_PER_LOOKUP`, default $0.20; free tier is only 50/mo), so
 * this wraps the provider call in a short KV cache keyed on the NORMALIZED
 * address so a preview→commit round trip costs exactly one provider call.
 *
 * Deliberately NOT per-user: the estimate is not user-specific data (it's a
 * provider's AVM figure for an address, not tied to who asked), so two
 * household members — or a web preview followed by a mobile commit, or vice
 * versa — requesting the same address within the window also dedupe onto one
 * provider call. That's a bonus this key shape gets for free, not a behavior
 * any caller depends on.
 *
 * Only a SUCCESSFUL estimate is cached. A thrown `HomeValueError` (rate
 * limited, not found, transient, …) propagates to the caller uncached, so the
 * very next attempt always retries the live provider rather than replaying a
 * failure for TTL_SECONDS.
 *
 * NOT used by the monthly refresh cron (lib/home-value/refresh.ts) or the
 * manual "Refresh now" action/route (`refreshHomeValue`,
 * `POST /api/accounts/[id]/home-value/sync`) — those exist specifically to
 * fetch a fresh value on demand, so they call the provider directly.
 *
 * Callers MUST run their Plus-tier gate / rate limits / ownership checks
 * BEFORE calling this — it is a cache around the provider call, not a new
 * gate, and must never let a cached value bypass an existing one.
 */

import type { KVNamespace } from "@cloudflare/workers-types";
import { sha256Hex } from "@/lib/crypto";
import { logger } from "@/lib/log";
import { getHomeValueProvider, type HomeValueAddress, type HomeValueEstimate } from "@/lib/home-value";

const log = logger.child({ module: "home-value.cached-estimate" });

/** 10 minutes — long enough to dedupe a preview→commit round trip (web or
 *  mobile, same or different household member), short enough that a
 *  genuinely new estimate request is never stale for long. */
const TTL_SECONDS = 600;
const KEY_PREFIX = "homeval:";

/** Minimal env slice this helper needs — callers pass their full CompoundEnv. */
export interface HomeValueCacheEnv {
  KV_CACHE: KVNamespace;
}

/** Lowercase + trim + collapse internal whitespace so "123  Main St" and
 *  "123 Main St" (or differing case) share one cache entry. Inputs are
 *  already schema-parsed (trimmed, length-bounded) by every call site. */
function normalize(part: string | null | undefined): string {
  return (part ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

async function cacheKeyFor(address: HomeValueAddress): Promise<string> {
  const normalized = [
    normalize(address.line1),
    normalize(address.city),
    normalize(address.state),
    normalize(address.postalCode),
  ].join("|");
  return `${KEY_PREFIX}${await sha256Hex(normalized)}`;
}

/**
 * Read-through cache around `getHomeValueProvider().estimateByAddress()`. A KV
 * hit skips the provider call entirely; a miss calls through and, ONLY on
 * success, writes the result for TTL_SECONDS before returning it. KV read/
 * write failures are non-fatal — this is a cost optimization layered on top
 * of the provider call, never a new failure mode for the estimate flow.
 */
export async function estimateByAddressCached(
  env: HomeValueCacheEnv,
  address: HomeValueAddress,
): Promise<HomeValueEstimate> {
  const key = await cacheKeyFor(address);

  const cached = await env.KV_CACHE.get(key).catch(() => null);
  if (cached) {
    try {
      log.debug("estimate_cache_hit", { key });
      return JSON.parse(cached) as HomeValueEstimate;
    } catch {
      // Corrupt/unexpected cache payload — fall through to a live lookup.
    }
  }
  log.debug("estimate_cache_miss", { key });

  // Propagate a provider failure (HomeValueError or otherwise) uncached —
  // only a successful estimate is worth reusing.
  const estimate = await getHomeValueProvider().estimateByAddress(address);

  await env.KV_CACHE.put(key, JSON.stringify(estimate), { expirationTtl: TTL_SECONDS }).catch(() => undefined);
  return estimate;
}
