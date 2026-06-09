/**
 * KV-cached read of the user's categories.
 *
 * Categories rarely change — they're seeded at signup, and users only add
 * a handful over their lifetime. But every page that renders a category
 * icon (dashboard, transactions, budget, etc.) joins against `categories`.
 * Pulling the list once into KV with a 1-hour TTL eliminates a D1 round
 * trip on the hot path.
 *
 * Invalidation: on every mutating server action that touches categories,
 * call `invalidateCategoriesForUser(userId, env)`. The settings page +
 * Plaid sync paths don't read this cache (they read D1 directly for
 * write-after-read consistency).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { isFlowRole } from "@/lib/categories/flow-role";
import { logger } from "@/lib/log";

const log = logger.child({ module: "categories-cache" });

const TTL_SECONDS = 60 * 60; // 1 hour

export interface CategoryLite {
  id:        string;
  name:      string;
  icon:      string;
  color:     string;
  is_income: boolean;
  is_archived?: boolean;
  sort_order?: number;
  /** Wealth-building reporting tag (migration 0061): 'saving' | 'investing'
   *  | 'debt_paydown' | null. Orthogonal to kind — drives budget grouping +
   *  the wealth-building rollup only, never an aggregate. */
  flow_role?: import("@/lib/categories/flow-role").FlowRole | null;
}

function key(userId: string): string {
  // Bumped to v3 when flow_role was added — v2 entries lack the field, so a
  // bump forces recompute instead of serving rows with flow_role=undefined.
  return `categories:${userId}:v3`;
}

/**
 * Read-through KV cache. Returns ACTIVE (non-archived) categories sorted
 * by sort_order.
 */
export async function getCategoriesForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<CategoryLite[]> {
  const cached = await env.KV_CACHE.get(key(userId));
  if (cached) {
    try {
      const list = JSON.parse(cached) as CategoryLite[];
      log.debug("categories_cache_hit", { userId, count: list.length });
      return list;
    } catch { /* recompute */ }
  }
  log.debug("categories_cache_miss", { userId });

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT id, name, icon, color, is_income, is_archived, sort_order, flow_role
       FROM categories
       WHERE user_id = ?
          OR (household_id IS NOT NULL AND household_id = (
               SELECT household_id FROM profiles WHERE id = ? LIMIT 1
             ))
       ORDER BY sort_order`,
    )
    .bind(userId, userId)
    .all<{
      id: string; name: string; icon: string; color: string;
      is_income: number; is_archived: number; sort_order: number;
      flow_role: string | null;
    }>();

  const list: CategoryLite[] = (results ?? [])
    .filter((r) => r.is_archived === 0)
    .map((r) => ({
      id:         r.id,
      name:       r.name,
      icon:       r.icon,
      color:      r.color,
      is_income:  r.is_income === 1,
      is_archived: r.is_archived === 1,
      sort_order: r.sort_order,
      flow_role:  isFlowRole(r.flow_role) ? r.flow_role : null,
    }));

  await env.KV_CACHE.put(key(userId), JSON.stringify(list), { expirationTtl: TTL_SECONDS });
  log.debug("categories_cache_put", { userId, count: list.length, ttl: TTL_SECONDS });
  return list;
}

/**
 * Bust the cache. Call after any create/update/delete/archive of a
 * category, OR after a new user is seeded.
 */
export async function invalidateCategoriesForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<void> {
  // A category's flow_role (saving/investing) drives the wealth-building
  // rollup, so tagging/retagging/archiving one must refresh that cache too.
  // Scope-discriminated key, so a single bust covers the household. Dynamic
  // import avoids a static cycle (wealth-building → household → …).
  const { invalidateWealthBuildingCaches } = await import("@/lib/wealth-building");
  await Promise.all([
    env.KV_CACHE.delete(key(userId)),
    invalidateWealthBuildingCaches(userId, env),
  ]);
  log.info("categories_cache_invalidated", { userId });
}

/**
 * Bust the KV cache for every member of a household.
 * Call after any mutation to a household-scoped category so all members
 * see the change on their next render.
 */
export async function invalidateCategoriesForHousehold(
  householdId: string,
  env:         CompoundEnv,
): Promise<void> {
  const { results } = await env.DB_CORE
    .prepare("SELECT id FROM profiles WHERE household_id = ? LIMIT 20")
    .bind(householdId)
    .all<{ id: string }>();
  const ids = (results ?? []).map((m) => m.id);
  await Promise.all(ids.map((id) => env.KV_CACHE.delete(key(id))));
  log.info("categories_cache_invalidated_household", { householdId, memberCount: ids.length });
}

/**
 * Household-aware variant: returns the merged categories list across
 * every user id in the given scope. Each member keeps their own
 * category list — the combined household view just unions them so a
 * member's dashboard can render the owner's category icons against
 * the owner's transactions. Reuses per-user KV caches.
 */
export async function getCategoriesForScope(
  userIds: string[],
  env:     CompoundEnv,
): Promise<CategoryLite[]> {
  const lists = await Promise.all(
    userIds.map((uid) => getCategoriesForUser(uid, env)),
  );
  const merged = lists.flat();

  // Categories are per-user — each household member has their own
  // default set seeded on signup. Without dedup, the household view
  // would show "Groceries" twice (one row per member). Dedup by
  // case-insensitive name; the first user's copy wins so category_id
  // references stay stable for that user's own transactions.
  const seen = new Set<string>();
  const out: CategoryLite[] = [];
  for (const c of merged) {
    const key = c.name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}
