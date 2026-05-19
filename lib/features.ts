/**
 * Server-side feature flags.
 *
 * D1 is the source of truth. KV is the read cache (TTL 60s).
 * Admin writes invalidate KV explicitly so the toggle is effective
 * within the next cache miss.
 *
 * Two usage shapes:
 *
 *   if (await isFeatureEnabled("recurring_merchant_detection")) { ... }
 *   if (await isFeatureEnabledFor("manual_balance_refresh", userId)) { ... }
 *
 * Fallback: if D1 is unreachable AND KV is empty, returns the supplied
 * `fallback` argument (default false). "Fail closed" for opt-in features.
 */

import { CacheService } from "@/lib/db";
import { getEnvAsync } from "@/lib/cf-context";

export interface FeatureFlag {
  key: string;
  enabled: boolean;
  description: string | null;
  enabled_for_user_ids: string[];
  created_at: string;
  updated_at: string;
}

interface FlagRow {
  key: string;
  enabled: number;
  description: string | null;
  enabled_for_user_ids: string;
  created_at: string;
  updated_at: string;
}

function deserialize(row: FlagRow): FeatureFlag {
  let ids: string[] = [];
  try {
    const parsed = JSON.parse(row.enabled_for_user_ids);
    if (Array.isArray(parsed)) ids = parsed.filter((x) => typeof x === "string");
  } catch {
    /* fall through */
  }
  return {
    key: row.key,
    enabled: row.enabled === 1,
    description: row.description,
    enabled_for_user_ids: ids,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function readFromD1(): Promise<FeatureFlag[]> {
  const env = await getEnvAsync();
  const rows = await env.DB_CORE.prepare(
    `SELECT key, enabled, description, enabled_for_user_ids, created_at, updated_at
     FROM feature_flags`,
  ).all<FlagRow>();
  return (rows.results ?? []).map(deserialize);
}

export async function getFeatureFlag(key: string): Promise<FeatureFlag | null> {
  const env = await getEnvAsync();
  const cache = new CacheService(env.KV_CACHE);
  const cached = await cache.get<FeatureFlag>(CacheService.featureFlagKey(key));
  if (cached) return cached;

  // Miss — pull the whole table and warm every key in one shot.
  let flags: FeatureFlag[] = [];
  try {
    flags = await readFromD1();
  } catch {
    return null;
  }

  await Promise.all(
    flags.map((f) =>
      cache.set(CacheService.featureFlagKey(f.key), f, CacheService.FEATURE_FLAG_TTL),
    ),
  );
  // Also store the full list for the admin UI to avoid a second round-trip.
  await cache.set(CacheService.featureFlagsAllKey(), flags, CacheService.FEATURE_FLAG_TTL);

  return flags.find((f) => f.key === key) ?? null;
}

export async function isFeatureEnabled(key: string, fallback = false): Promise<boolean> {
  try {
    const flag = await getFeatureFlag(key);
    return flag ? flag.enabled : fallback;
  } catch {
    return fallback;
  }
}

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

export async function listFeatureFlags(): Promise<FeatureFlag[]> {
  const env = await getEnvAsync();
  const cache = new CacheService(env.KV_CACHE);
  const cached = await cache.get<FeatureFlag[]>(CacheService.featureFlagsAllKey());
  if (cached) return cached.slice().sort((a, b) => a.key.localeCompare(b.key));

  const flags = await readFromD1();
  await cache.set(CacheService.featureFlagsAllKey(), flags, CacheService.FEATURE_FLAG_TTL);
  await Promise.all(
    flags.map((f) =>
      cache.set(CacheService.featureFlagKey(f.key), f, CacheService.FEATURE_FLAG_TTL),
    ),
  );
  return flags.slice().sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Invalidate every cached flag entry. Called from admin write actions so
 * the change is visible on the next read instead of waiting up to 60s.
 */
export async function invalidateFeatureFlagCache(): Promise<void> {
  const env = await getEnvAsync();
  const cache = new CacheService(env.KV_CACHE);
  await Promise.all([
    cache.delete(CacheService.featureFlagsAllKey()),
    cache.deletePrefix("feature:flag:"),
  ]);
}

/** No-op in the Workers runtime — kept for jest test imports. */
export function __resetFeatureFlagCache(): void {
  /* intentionally empty */
}
