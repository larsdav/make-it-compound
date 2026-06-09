/**
 * KV-cached read of the user's accounts (lightweight projection used by
 * filter dropdowns, recent-txn hydration, etc.). Balance data is NOT
 * cached here — pages that need fresh balances read from D1 directly.
 *
 * 10-minute TTL — accounts rarely change. Invalidated by every account
 * mutation in app/(app)/actions.ts.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { decryptAccountMask } from "@/lib/encryption";
import { logger } from "@/lib/log";

const log = logger.child({ module: "accounts-cache" });

const TTL_SECONDS = 10 * 60;

export interface AccountLite {
  id:   string;
  name: string;
  mask: string | null;
}

function key(userId: string): string {
  return `accounts-lite:${userId}:v1`;
}

export async function getAccountsLiteForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<AccountLite[]> {
  const cached = await env.KV_CACHE.get(key(userId));
  if (cached) {
    try {
      const list = JSON.parse(cached) as AccountLite[];
      log.debug("accounts_cache_hit", { userId, count: list.length });
      return list;
    } catch { /* recompute */ }
  }
  log.debug("accounts_cache_miss", { userId });

  const { results } = await env.DB_CORE
    .prepare("SELECT id, name, mask FROM accounts WHERE user_id = ? ORDER BY name LIMIT 200")
    .bind(userId)
    .all<{ id: string; name: string; mask: string | null }>();

  const list: AccountLite[] = (results ?? []).map((a) => ({
    id:   a.id,
    name: a.name,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));

  await env.KV_CACHE.put(key(userId), JSON.stringify(list), { expirationTtl: TTL_SECONDS });
  log.debug("accounts_cache_put", { userId, count: list.length, ttl: TTL_SECONDS });
  return list;
}

export async function invalidateAccountsForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<void> {
  await env.KV_CACHE.delete(key(userId));
  log.info("accounts_cache_invalidated", { userId });
}

/**
 * Household-aware variant: returns the merged accounts list across every
 * user id in the given scope. Reuses the per-user KV cache so a
 * single-user scope is a single cache read, and a multi-user household
 * is parallel reads + a concat. No new cache entry is created — the
 * underlying per-user caches stay the source of truth and existing
 * invalidation paths still work.
 */
export async function getAccountsLiteForScope(
  userIds: string[],
  env:     CompoundEnv,
): Promise<AccountLite[]> {
  const lists = await Promise.all(
    userIds.map((uid) => getAccountsLiteForUser(uid, env)),
  );
  return lists.flat();
}
