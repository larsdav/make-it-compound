/**
 * Merchant auto-categorization overrides — the user-configurable layer on top
 * of the hardcoded "everything-store" defaults (lib/merchants/variable-spend
 * isMultiCategoryRetailer). Backed by merchant_automap_overrides (migration
 * 0105), owner-scoped (Gap 2).
 *
 * A merchant in the EFFECTIVE abstain set is never auto-mapped: the four
 * mapping-based methods' mapUnmapped* passes skip it (no AI guess) and the
 * shared rule-learner (dbLearnMappingRuleAndBackApply) refuses to learn a
 * blanket rule or back-apply for it. The charge always stays in the manual
 * review queue so the user assigns each order on its own.
 *
 *   effective abstain =
 *     (hardcoded defaults  ∪  rows where mode='abstain')
 *                          −  rows where mode='auto'
 *
 * resolved against the NORMALIZED merchant key (lib/merchants/normalize).
 *
 * Best-effort everywhere it's read from the mapping hot path: a load failure
 * falls back to the hardcoded defaults rather than failing categorization.
 *
 * Behavioral contract: specs/budget-methods.md §Mapping rules → Merchant
 * auto-map overrides.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { D1Queryable } from "@/lib/db/server-session";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import {
  isMultiCategoryRetailer,
  multiCategoryRetailerDefaults,
} from "@/lib/merchants/variable-spend";
import { logger } from "@/lib/log";

const log = logger.child({ module: "budget-methods.merchant-automap" });

export type MerchantAutomapMode = "abstain" | "auto";

export interface MerchantAutomapOverrideRow {
  merchantNormalized: string;
  merchantLabel: string;
  mode: MerchantAutomapMode;
}

/** Load all of one owner's overrides as a normalized-key → mode map. */
async function loadOverrideMap(
  core: D1Queryable,
  ownerId: string,
): Promise<Map<string, MerchantAutomapMode>> {
  const { results } = await core
    .prepare(
      `SELECT merchant_normalized, mode FROM merchant_automap_overrides WHERE user_id = ?`,
    )
    .bind(ownerId)
    .all<{ merchant_normalized: string; mode: MerchantAutomapMode }>();
  return new Map((results ?? []).map((r) => [r.merchant_normalized, r.mode]));
}

/** Effective abstain decision for one normalized key given the override map. */
function abstainForKey(
  normalizedKey: string,
  overrides: Map<string, MerchantAutomapMode>,
): boolean {
  const override = overrides.get(normalizedKey);
  if (override) return override === "abstain";
  return isMultiCategoryRetailer(normalizedKey);
}

/**
 * Split a set of unmapped transactions into the ones the auto-mapper may touch
 * and the ones to leave for manual review (effective abstain set). One override
 * load per call. On any failure, falls back to the hardcoded defaults so
 * categorization still proceeds.
 */
export async function partitionAbstained<T extends { merchant: string }>(
  env: CompoundEnv,
  ownerId: string,
  txns: T[],
): Promise<{ autoMappable: T[]; abstained: T[] }> {
  if (txns.length === 0) return { autoMappable: [], abstained: [] };
  let overrides = new Map<string, MerchantAutomapMode>();
  try {
    overrides = await loadOverrideMap(env.DB_CORE, ownerId);
  } catch (err) {
    log.error("override_load_failed", { ownerId, err });
    // Fall through with an empty map → hardcoded defaults only.
  }
  const autoMappable: T[] = [];
  const abstained: T[] = [];
  for (const t of txns) {
    const normalized = normalizeMerchant(t.merchant);
    // Empty merchant after normalization → no reliable signal for the AI mapper;
    // route to manual review rather than producing a garbage guess.
    if (!normalized || abstainForKey(normalized, overrides)) abstained.push(t);
    else autoMappable.push(t);
  }
  return { autoMappable, abstained };
}

/**
 * True when a single merchant (NORMALIZED key) is in the owner's effective
 * abstain set — used by the rule-learner to refuse a blanket rule. Best-effort:
 * a load failure falls back to the hardcoded defaults.
 */
export async function isNormalizedMerchantAbstained(
  core: D1Queryable,
  ownerId: string,
  normalizedKey: string,
): Promise<boolean> {
  try {
    const overrides = await loadOverrideMap(core, ownerId);
    return abstainForKey(normalizedKey, overrides);
  } catch (err) {
    log.error("abstain_check_failed", { ownerId, err });
    return isMultiCategoryRetailer(normalizedKey);
  }
}

// ── Management surface (settings list + inline toggle) ───────────────────────

export interface MerchantAutomapListEntry {
  merchantNormalized: string;
  merchantLabel: string;
  /** Current effective state — true = never auto-mapped. */
  abstain: boolean;
  /** Whether this merchant is one of the hardcoded everything-store defaults. */
  isDefault: boolean;
}

/**
 * The full effective auto-map override list for the management UI: every
 * hardcoded default plus every user override, deduped by normalized key, each
 * with its current effective state. Sorted by label.
 */
export async function listMerchantAutomapEntries(
  core: D1Queryable,
  ownerId: string,
): Promise<MerchantAutomapListEntry[]> {
  const overrides = await loadOverrideMap(core, ownerId);
  const labelByKey = new Map<string, string>();
  const { results } = await core
    .prepare(
      `SELECT merchant_normalized, merchant_label FROM merchant_automap_overrides WHERE user_id = ?`,
    )
    .bind(ownerId)
    .all<{ merchant_normalized: string; merchant_label: string }>();
  for (const r of results ?? []) labelByKey.set(r.merchant_normalized, r.merchant_label);

  const defaults = new Set(multiCategoryRetailerDefaults());
  const keys = new Set<string>([...defaults, ...overrides.keys()]);

  const entries: MerchantAutomapListEntry[] = [];
  for (const key of keys) {
    entries.push({
      merchantNormalized: key,
      // Prefer a user-saved label; defaults fall back to the normalized key.
      merchantLabel:      labelByKey.get(key) ?? key,
      abstain:            abstainForKey(key, overrides),
      isDefault:          defaults.has(key),
    });
  }
  entries.sort((a, b) => a.merchantLabel.localeCompare(b.merchantLabel));
  return entries;
}

/**
 * Set a merchant's auto-map preference. `abstain=true` means "never
 * auto-categorize"; `abstain=false` means "auto-categorize as normal".
 *
 * To keep the table minimal we only persist a row when it DIVERGES from the
 * default: a preference equal to the hardcoded default deletes any existing
 * override (revert to default) instead of storing a redundant row.
 */
export async function setMerchantAutomapOverride(
  core: D1Queryable,
  ownerId: string,
  rawMerchant: string,
  abstain: boolean,
): Promise<{ merchantNormalized: string }> {
  const normalized = normalizeMerchant(rawMerchant);
  const label = rawMerchant.trim() || normalized;
  const isDefaultAbstain = isMultiCategoryRetailer(normalized);

  // Preference matches the default → no override row needed.
  if (abstain === isDefaultAbstain) {
    await core
      .prepare(`DELETE FROM merchant_automap_overrides WHERE user_id = ? AND merchant_normalized = ?`)
      .bind(ownerId, normalized)
      .run();
    return { merchantNormalized: normalized };
  }

  const mode: MerchantAutomapMode = abstain ? "abstain" : "auto";
  await core
    .prepare(
      `INSERT INTO merchant_automap_overrides (id, user_id, merchant_normalized, merchant_label, mode)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, merchant_normalized) DO UPDATE SET
         merchant_label = excluded.merchant_label,
         mode           = excluded.mode,
         updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), ownerId, normalized, label, mode)
    .run();
  return { merchantNormalized: normalized };
}
