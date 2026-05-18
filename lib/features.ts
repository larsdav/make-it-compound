/**
 * Server-side feature flags with a 5-minute in-process cache.
 *
 * Flags live in the public.feature_flags table (see migration 0027). The
 * admin can toggle them at /admin/feature-flags without a deploy; this
 * module re-fetches the whole table at most once per CACHE_TTL_MS so a
 * burst of requests doesn't hammer Postgres.
 *
 * Two usage shapes:
 *
 *   // Pure on/off
 *   if (await isFeatureEnabled("recurring_merchant_detection")) { ... }
 *
 *   // Per-user — flag enabled if the global toggle is on OR the user is
 *   // in the explicit allow-list. Lets us soft-launch to a small group
 *   // before flipping the global flag.
 *   if (await isFeatureEnabledFor("manual_balance_refresh", userId)) { ... }
 *
 * Fallback behaviour: if the flag row is missing or the DB query fails,
 * we return the supplied `fallback` argument (default false). The intent
 * is "fail closed" for opt-in features and "fail open" for legacy
 * behaviour the caller wants to preserve.
 *
 * Cache scope: per Node.js process. In a serverless deploy with many cold
 * starts this means each instance loads its own cache once. That's fine —
 * the cost we're avoiding is the per-request DB round-trip, not first-load.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type { FeatureFlag } from "@/supabase/types";

const CACHE_TTL_MS = 5 * 60 * 1000;

type Cache = {
  loadedAt: number;
  byKey:    Map<string, FeatureFlag>;
};

// Module-level cache. Initialized lazily on first read.
let cache: Cache | null = null;

// In-flight load promise — coalesces concurrent first-load callers so we
// only issue one query under a thundering herd.
let inflight: Promise<Cache> | null = null;

async function loadCache(): Promise<Cache> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("feature_flags")
    .select("key, enabled, description, enabled_for_user_ids, created_at, updated_at");

  if (error) {
    // Don't poison the cache on transient DB error — return an empty cache
    // for this call; the next request will retry.
    return { loadedAt: Date.now(), byKey: new Map() };
  }

  const byKey = new Map<string, FeatureFlag>();
  for (const row of data ?? []) byKey.set(row.key, row as FeatureFlag);
  return { loadedAt: Date.now(), byKey };
}

async function getCache(): Promise<Cache> {
  const now = Date.now();
  if (cache && now - cache.loadedAt < CACHE_TTL_MS) return cache;
  if (inflight) return inflight;

  inflight = loadCache().then((c) => {
    cache    = c;
    inflight = null;
    return c;
  }).catch((err) => {
    inflight = null;
    throw err;
  });

  return inflight;
}

/**
 * Returns the raw flag row, or null if it doesn't exist.
 * Useful for the admin UI which needs to render rows that aren't yet defined
 * in code as well as known ones.
 */
export async function getFeatureFlag(key: string): Promise<FeatureFlag | null> {
  const { byKey } = await getCache();
  return byKey.get(key) ?? null;
}

/** True if the flag's `enabled` column is true. Ignores per-user allow-list. */
export async function isFeatureEnabled(key: string, fallback = false): Promise<boolean> {
  try {
    const flag = await getFeatureFlag(key);
    if (!flag) return fallback;
    return flag.enabled;
  } catch {
    return fallback;
  }
}

/**
 * True if the global flag is on OR the user is in the allow-list.
 * Use this for canary rollouts.
 */
export async function isFeatureEnabledFor(
  key: string,
  userId: string,
  fallback = false,
): Promise<boolean> {
  try {
    const flag = await getFeatureFlag(key);
    if (!flag) return fallback;
    if (flag.enabled) return true;
    return flag.enabled_for_user_ids.includes(userId);
  } catch {
    return fallback;
  }
}

/** All flags currently in the cache. Sorted by key for stable admin rendering. */
export async function listFeatureFlags(): Promise<FeatureFlag[]> {
  const { byKey } = await getCache();
  return Array.from(byKey.values()).sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Force a cache refresh on the next read. Call this from the admin server
 * action that updates a flag, otherwise the toggle takes up to 5 minutes
 * to take effect for the admin themselves.
 */
export function invalidateFeatureFlagCache(): void {
  cache = null;
}

/** Test-only — reset cache between specs. */
export function __resetFeatureFlagCache(): void {
  cache    = null;
  inflight = null;
}
