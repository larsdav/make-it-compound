/**
 * KV-cached read of the user's categories.
 *
 * Categories rarely change — they're seeded at signup, and users only add
 * a handful over their lifetime. But every page that renders a category
 * icon (dashboard, transactions, budget, etc.) joins against `categories`.
 * Pulling the list once into KV with a 1-hour TTL eliminates a D1 round
 * trip on the hot path.
 *
 * ARCHIVED CATEGORIES ARE INCLUDED (v4, 2026-06-12). Archiving is the
 * non-destructive retire path — historical transactions keep their
 * category_id — so id→name/icon resolution MUST still work for archived
 * rows or every old transaction in an archived category renders as
 * "Uncategorized" (the 2026-06-12 incident). Surfaces that OFFER categories
 * (pickers, budget add, AI prompt lists) filter via `activeCategories()` /
 * `getActiveCategoriesForScope()`; surfaces that RESOLVE a category_id use
 * the full list.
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
  // v3 → v4: archived categories are now INCLUDED (with is_archived set) so
  // historical transactions in archived categories still resolve. v3 entries
  // were active-only, so a bump forces recompute.
  return `categories:${userId}:v4`;
}

/**
 * Read-through KV cache. Returns ALL of the user's categories (including
 * archived — see module doc) sorted A-Z by name (every list/picker surface
 * is alphabetical; sort_order is seed order only). Filter with
 * `activeCategories()` before offering them in a picker.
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
       ORDER BY name COLLATE NOCASE`,
    )
    .bind(userId, userId)
    .all<{
      id: string; name: string; icon: string; color: string;
      is_income: number; is_archived: number; sort_order: number;
      flow_role: string | null;
    }>();

  const list: CategoryLite[] = (results ?? [])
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

/** Active (non-archived) subset, for surfaces that OFFER categories. */
export function activeCategories(list: CategoryLite[]): CategoryLite[] {
  return list.filter((c) => !c.is_archived);
}

/**
 * Dedup by case-insensitive name — first copy wins. Household members each
 * have their own seeded default set, so an un-deduped household picker
 * would show "Groceries" once per member.
 */
export function dedupeByName(list: CategoryLite[]): CategoryLite[] {
  const seen = new Set<string>();
  const out: CategoryLite[] = [];
  for (const c of list) {
    const key = c.name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/** Picker-ready subset: active only, household-deduped. */
export function pickerCategories(list: CategoryLite[]): CategoryLite[] {
  return dedupeByName(activeCategories(list));
}

/**
 * Household-aware variant: returns the FULL merged categories list across
 * every user id in the given scope — every member's rows, archived
 * included, NO dedup. This is the resolution list: building an id→category
 * map from anything narrower silently renders some members' (or archived)
 * transactions as "Uncategorized". Reuses per-user KV caches.
 *
 * For pickers use `getActiveCategoriesForScope` instead.
 */
export async function getCategoriesForScope(
  userIds: string[],
  env:     CompoundEnv,
): Promise<CategoryLite[]> {
  const lists = await Promise.all(
    userIds.map((uid) => getCategoriesForUser(uid, env)),
  );
  return lists.flat();
}

/**
 * Picker variant: active categories only, deduped across the household.
 *
 * Categories are per-user — each household member has their own default
 * set seeded on signup. Without dedup, a household picker would show
 * "Groceries" twice (one row per member). Dedup by case-insensitive name;
 * the first user's copy wins so category_id references stay stable for
 * that user's own transactions.
 */
export async function getActiveCategoriesForScope(
  userIds: string[],
  env:     CompoundEnv,
): Promise<CategoryLite[]> {
  return pickerCategories(await getCategoriesForScope(userIds, env));
}
