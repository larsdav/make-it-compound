/**
 * Structure reconcile for the id-keyed mapping methods (envelope, zero_based).
 *
 * THE PROBLEM IT SOLVES (2026-06-22 incident): when a user leaves a method and
 * later returns, the method's onboarding clean-replace used to DELETE the
 * structure (envelope_buckets / zero_based_categories) and re-INSERT it with
 * fresh UUIDs. That:
 *   • dropped every transaction→bucket mapping (and envelope carry ledger), and
 *   • silently ORPHANED `method_mapping_rules` + `method_category_links` — their
 *     target_id still pointed at the now-deleted bucket ids, so the lazy mapper's
 *     "dead target → AI fallthrough" guard discarded 100% of the user's learned
 *     rules and re-guessed every transaction from scratch (gas → Entertainment).
 *
 * THE FIX: re-onboarding RECONCILES by name instead of wiping. An incoming
 * bucket/category whose name matches an existing one REUSES that row's id (and
 * un-soft-deletes it), so its mappings, envelope carries, mapping rules, and
 * category links all stay bound — transactions "stick" to the structure on
 * return. Only genuinely removed names are deleted (their rows + dangling
 * rules/links pruned). A brand-new user has no existing rows, so reconcile
 * degenerates to a plain insert — first-time onboarding is unchanged.
 *
 * fifty_thirty_twenty and custom don't need this: 50/30/20 mapping targets are
 * the fixed literals needs|wants|savings (never regenerated), and custom targets
 * are template-derived snapshot ids that stay stable across a re-snapshot.
 *
 * Behavioral contract: specs/budget-methods.md §Returning to a method.
 */

import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { D1Queryable } from "@/lib/db/server-session";
import type { MappingRuleMethod } from "@/lib/budget-methods/mapping-rules";

/** A normalized name key — trimmed + case-folded so "Gasoline" reuses
 *  "gasoline"/" Gasoline ". */
function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

export interface ExistingRow {
  id: string;
  name: string;
  /** Soft-delete stamp; live rows (null) are preferred over soft-deleted ones
   *  when both share a name, so a reused row comes back live. */
  deletedAt?: string | null;
}

export interface ReconcilePlan {
  /** One id per incoming row, in incoming order: the reused existing id when the
   *  name matched, otherwise a freshly minted id. */
  assignedIds: string[];
  /** Existing ids that were matched + reused (a subset of assignedIds). */
  reusedIds: string[];
  /** Existing ids NOT reused → their rows (and mappings/ledger/rules/links) are
   *  removed by the caller. */
  removedIds: string[];
}

/**
 * Pure name-match planner. Each incoming name reuses the id of an existing row
 * with the same name key (live rows preferred, each existing id consumed at
 * most once so duplicate incoming names don't collide on one id); unmatched
 * incoming names get a fresh id from `mintId`. Existing rows left unmatched are
 * reported as removed.
 */
export function planStructureReconcile(
  existing: ReadonlyArray<ExistingRow>,
  incomingNames: readonly string[],
  mintId: () => string,
): ReconcilePlan {
  // Live rows first so a live duplicate is preferred over a soft-deleted one.
  const pools = new Map<string, string[]>();
  const ordered = [...existing].sort(
    (a, b) => (a.deletedAt ? 1 : 0) - (b.deletedAt ? 1 : 0),
  );
  for (const r of ordered) {
    const k = nameKey(r.name);
    const pool = pools.get(k);
    if (pool) pool.push(r.id);
    else pools.set(k, [r.id]);
  }

  const assignedIds: string[] = [];
  const reusedIds: string[] = [];
  const used = new Set<string>();
  for (const name of incomingNames) {
    const pool = pools.get(nameKey(name));
    const reuse = pool && pool.length > 0 ? pool.shift() : undefined;
    if (reuse) {
      assignedIds.push(reuse);
      reusedIds.push(reuse);
      used.add(reuse);
    } else {
      assignedIds.push(mintId());
    }
  }

  const removedIds = existing.filter((r) => !used.has(r.id)).map((r) => r.id);
  return { assignedIds, reusedIds, removedIds };
}

/**
 * Statements that prune `method_mapping_rules` + `method_category_links` rows
 * whose target_id is NOT one of the kept (live) target ids — i.e. rules/links
 * left dangling by a removed bucket/category. With id-preserving reconcile the
 * kept targets stay valid automatically; this only sweeps the genuinely-gone
 * ones so orphans can never silently accumulate again.
 *
 * Returns prepared statements so the caller can fold them into the same atomic
 * D1 batch as the structure rewrite. keptTargetIds is the method's full live
 * target set (small — one per bucket/category, well under D1's 100-bind cap).
 */
export function pruneOrphanMappingTargetsStmts(
  core: D1Queryable,
  userId: string,
  method: MappingRuleMethod,
  keptTargetIds: readonly string[],
): D1PreparedStatement[] {
  const placeholders = keptTargetIds.map(() => "?").join(",");
  const notIn = keptTargetIds.length ? ` AND target_id NOT IN (${placeholders})` : "";
  return [
    core
      .prepare(`DELETE FROM method_mapping_rules WHERE user_id = ? AND method = ?${notIn}`)
      .bind(userId, method, ...keptTargetIds),
    core
      .prepare(`DELETE FROM method_category_links WHERE user_id = ? AND method = ?${notIn}`)
      .bind(userId, method, ...keptTargetIds),
  ];
}
