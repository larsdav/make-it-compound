/**
 * Merchant intelligence cache layer.
 *
 * Sits in front of Plaid Enrich. Every Plaid sync calls `lookupMerchant`
 * for each transaction; the function returns whatever the cache knows
 * about that merchant (logo, clean name, category hint, counterparty)
 * and asynchronously fills cache misses by queueing for the next enrich
 * pass.
 *
 * Design goals:
 *   1. **Pay once per merchant string, not per transaction.** First
 *      transaction for a merchant string queues a $0.002 enrich call;
 *      every subsequent transaction is a free D1 read.
 *   2. **Cross-user sharing.** The cache is global — user A's Starbucks
 *      enrich benefits user B's Starbucks instantly.
 *   3. **Never block the sync.** Cache misses do NOT call Plaid
 *      synchronously; they insert a 'pending' placeholder and let the
 *      enrich-drain cron pick it up.
 *   4. **Graceful when Enrich is off.** When PLAID_ENRICH_ENABLED is
 *      false, cache rows are inserted with status='disabled'. They sit
 *      idle, get bumped on each hit (so we can tell which would benefit
 *      most), and convert to 'pending' the moment the feature flips on.
 *
 * Keying:
 *   id = first 16 hex chars of SHA-256(normalizeMerchant(rawDescription))
 *   That's 64 bits of address space — collision-resistant well past
 *   any realistic merchant count (~10⁵–10⁶ globally).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { normalizeMerchant } from "@/lib/merchants/normalize";

export interface MerchantIntelligence {
  id:                     string;
  cleanMerchantName:      string | null;
  logoUrl:                string | null;
  brandLogoUrl:           string | null;
  website:                string | null;
  categoryHint:           string | null;
  categoryHintDetail:     string | null;
  mcc:                    string | null;
  counterpartyName:       string | null;
  counterpartyType:       string | null;
  /** Plaid Enrich stable merchant entity id. Migration 0024 — preferred
   *  rule key when present. Null until Enrich runs for this merchant. */
  entityId:               string | null;
  /** Pass-through merchants only (Venmo + recipient). Migration 0024. */
  counterpartyEntityId:   string | null;
  enrichStatus:           "pending" | "ok" | "failed" | "disabled";
}

/** Stable, collision-resistant id for a raw description. */
export async function merchantIdFor(rawDescription: string | null | undefined): Promise<string | null> {
  const normalized = normalizeMerchant(rawDescription ?? "");
  if (!normalized) return null;
  const bytes = new TextEncoder().encode(normalized);
  const buf   = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Single-row cache read. Returns the intelligence row when present,
 * `null` otherwise. Bumps hit_count asynchronously on a hit (fire-and-
 * forget so the read isn't blocked by the bookkeeping write).
 *
 * The caller (Plaid sync) wraps multiple lookups in `lookupMany` to
 * batch the I/O instead of round-tripping per transaction.
 */
export async function lookupMerchant(
  rawDescription: string,
  env:            CompoundEnv,
): Promise<MerchantIntelligence | null> {
  const id = await merchantIdFor(rawDescription);
  if (!id) return null;

  type Row = {
    id: string;
    clean_merchant_name: string | null;
    logo_url: string | null;
    brand_logo_url: string | null;
    website: string | null;
    category_hint: string | null;
    category_hint_detail: string | null;
    mcc: string | null;
    counterparty_name: string | null;
    counterparty_type: string | null;
    entity_id: string | null;
    counterparty_entity_id: string | null;
    enrich_status: "pending" | "ok" | "failed" | "disabled";
  };
  const row = await env.DB_CACHE
    .prepare(
      `SELECT id, clean_merchant_name, logo_url, brand_logo_url, website,
              category_hint, category_hint_detail, mcc,
              counterparty_name, counterparty_type,
              entity_id, counterparty_entity_id, enrich_status
       FROM merchant_intelligence WHERE id = ? LIMIT 1`,
    )
    .bind(id)
    .first<Row>();
  if (!row) return null;

  // Bump hit counter — best-effort. Not awaited.
  void env.DB_CACHE
    .prepare("UPDATE merchant_intelligence SET hit_count = hit_count + 1 WHERE id = ?")
    .bind(id)
    .run()
    .catch(() => undefined);

  return {
    id:                  row.id,
    cleanMerchantName:   row.clean_merchant_name,
    logoUrl:             row.logo_url,
    brandLogoUrl:        row.brand_logo_url,
    website:             row.website,
    categoryHint:        row.category_hint,
    categoryHintDetail:  row.category_hint_detail,
    mcc:                 row.mcc,
    counterpartyName:    row.counterparty_name,
    counterpartyType:    row.counterparty_type,
    entityId:            row.entity_id,
    counterpartyEntityId: row.counterparty_entity_id,
    enrichStatus:        row.enrich_status,
  };
}

/**
 * Batched lookup keyed by raw description. Used by the Plaid sync so we
 * do one round-trip for the whole queue instead of N. Order of result
 * is undefined; caller looks up by description.
 */
export async function lookupMany(
  rawDescriptions: string[],
  env:             CompoundEnv,
): Promise<Map<string, MerchantIntelligence>> {
  const out = new Map<string, MerchantIntelligence>();
  if (rawDescriptions.length === 0) return out;

  // Compute all ids in parallel (SHA-256 is cheap; this is mostly the
  // event loop yielding between digests).
  const idsForDesc = await Promise.all(
    rawDescriptions.map(async (d) => ({ desc: d, id: await merchantIdFor(d) })),
  );
  const validIds = idsForDesc.filter((p): p is { desc: string; id: string } => !!p.id);
  if (validIds.length === 0) return out;

  // Dedup ids — multiple descriptions normalizing to the same hash
  // should only hit the row once.
  const uniqueIds = Array.from(new Set(validIds.map((p) => p.id)));
  const ph        = uniqueIds.map(() => "?").join(",");

  type Row = {
    id: string;
    clean_merchant_name: string | null;
    logo_url: string | null;
    brand_logo_url: string | null;
    website: string | null;
    category_hint: string | null;
    category_hint_detail: string | null;
    mcc: string | null;
    counterparty_name: string | null;
    counterparty_type: string | null;
    entity_id: string | null;
    counterparty_entity_id: string | null;
    enrich_status: "pending" | "ok" | "failed" | "disabled";
  };
  const { results } = await env.DB_CACHE
    .prepare(
      `SELECT id, clean_merchant_name, logo_url, brand_logo_url, website,
              category_hint, category_hint_detail, mcc,
              counterparty_name, counterparty_type,
              entity_id, counterparty_entity_id, enrich_status
       FROM merchant_intelligence WHERE id IN (${ph})`,
    )
    .bind(...uniqueIds)
    .all<Row>();

  const byId = new Map<string, MerchantIntelligence>();
  for (const row of results ?? []) {
    byId.set(row.id, {
      id:                   row.id,
      cleanMerchantName:    row.clean_merchant_name,
      logoUrl:              row.logo_url,
      brandLogoUrl:         row.brand_logo_url,
      website:              row.website,
      categoryHint:         row.category_hint,
      categoryHintDetail:   row.category_hint_detail,
      mcc:                  row.mcc,
      counterpartyName:     row.counterparty_name,
      counterpartyType:     row.counterparty_type,
      entityId:             row.entity_id,
      counterpartyEntityId: row.counterparty_entity_id,
      enrichStatus:         row.enrich_status,
    });
  }
  for (const { desc, id } of validIds) {
    const cached = byId.get(id);
    if (cached) out.set(desc, cached);
  }

  // Fire-and-forget hit-count bumps for everything that matched.
  if (byId.size > 0) {
    const hitIds = Array.from(byId.keys());
    const hp     = hitIds.map(() => "?").join(",");
    void env.DB_CACHE
      .prepare(`UPDATE merchant_intelligence SET hit_count = hit_count + 1 WHERE id IN (${hp})`)
      .bind(...hitIds)
      .run()
      .catch(() => undefined);
  }
  return out;
}

/**
 * Cache-miss path: INSERT a placeholder row for the next enrich pass to
 * pick up. Idempotent — re-inserting the same id is a no-op. Sets the
 * status to 'disabled' when enrich isn't licensed yet (so we still
 * track demand) or 'pending' when it is (so the cron picks it up).
 *
 * Safe to call even when we don't know the row is a miss; the
 * INSERT OR IGNORE handles re-runs without bumping the row state back.
 */
export async function ensurePlaceholder(
  rawDescription: string,
  env:            CompoundEnv,
): Promise<void> {
  const id = await merchantIdFor(rawDescription);
  if (!id) return;
  const normalized = normalizeMerchant(rawDescription);
  if (!normalized) return;
  const initialStatus = env.PLAID_ENRICH_ENABLED === "true" ? "pending" : "disabled";

  await env.DB_CACHE
    .prepare(
      `INSERT OR IGNORE INTO merchant_intelligence
         (id, raw_description, normalized_key, enrich_status)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(id, rawDescription.slice(0, 500), normalized, initialStatus)
    .run()
    .catch((err) => {
      // Best-effort. Cache miss shouldn't fail the sync.
      console.warn(
        "[merchant-intelligence] ensurePlaceholder failed:",
        err instanceof Error ? err.message : err,
      );
    });
}
