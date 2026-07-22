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
 *
 * Keying:
 *   id = first 16 hex chars of SHA-256(normalizeMerchant(rawDescription))
 *   That's 64 bits of address space — collision-resistant well past
 *   any realistic merchant count (~10⁵–10⁶ globally).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { enrichBatch, type EnrichRequestItem } from "@/lib/plaid/enrich";
import { logger } from "@/lib/log";

const log = logger.child({ module: "merchants.intelligence" });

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
 * Synchronous(-ish) cache fill for misses during sync.
 *
 * Calls Plaid Enrich inline for any input descriptions not already in the
 * cache (or sitting in 'disabled'/'pending' status with no real data) and
 * writes the results back so subsequent sync logic in the same request
 * benefits — most importantly, round-2 system-category detection and the
 * PFC fallback in lib/plaid/sync.ts.
 *
 * Cost shape: $2 per 1000 Plaid Enrich calls. `maxInlineCalls` is a hard
 * per-call cap so a first-sync with hundreds of new merchants can't
 * surprise-bill the account. Misses beyond the cap fall through to the
 * standard placeholder + drain cron path (same as before this helper
 * existed).
 *
 * Returns the merged map (existing cache hits + freshly-enriched rows).
 */
export interface FillContext {
  /** Per-description amount in cents (positive=outflow / negative=inflow), used to
   *  hint Plaid Enrich's direction. Missing entries default to OUTFLOW $1. */
  amountByDesc?: Map<string, number>;
  /** Most recent date YYYY-MM-DD per description, for the enrich `date_posted`
   *  field. Missing entries default to today. */
  dateByDesc?:   Map<string, string>;
}

export async function lookupManyWithInlineFill(
  rawDescriptions: string[],
  env:             CompoundEnv,
  opts:            {
    maxInlineCalls?: number;
    context?:        FillContext;
    /** Descriptions to exclude from Enrich ENTIRELY — no inline call AND no
     *  drain-cron placeholder (2026-07-22). The Plaid sync passes descs whose
     *  payload already carried an entity id + PFC, where a billed call would
     *  only re-derive free data. Cache HITS for these descs still return —
     *  the skip governs spend, not reads. */
    skipFill?:       Set<string>;
  } = {},
): Promise<Map<string, MerchantIntelligence>> {
  const maxInline = opts.maxInlineCalls ?? 50;
  const out = await lookupMany(rawDescriptions, env);

  // Identify misses + stale rows (disabled/pending with no real data).
  // A row in 'ok' status has been enriched — even if the fields are
  // sparse, Enrich already gave us its best answer. Don't re-call.
  const needFill = new Set<string>();
  for (const desc of rawDescriptions) {
    if (opts.skipFill?.has(desc)) continue;
    const cur = out.get(desc);
    if (!cur || cur.enrichStatus === "disabled" || cur.enrichStatus === "pending") {
      needFill.add(desc);
    }
  }

  if (needFill.size === 0) return out;

  // Cap inline cost. Anything beyond the cap still gets a placeholder so
  // the drain cron picks it up on the next run.
  const allMisses = Array.from(needFill);
  const inline    = allMisses.slice(0, maxInline);
  const overflow  = allMisses.slice(maxInline);
  await Promise.all(overflow.map((d) => ensurePlaceholder(d, env)));

  // Compute ids for the inline batch + ensure placeholder rows exist
  // (Enrich result UPDATEs need an existing row to land on).
  const idForDesc = new Map<string, string>();
  await Promise.all(
    inline.map(async (desc) => {
      const id = await merchantIdFor(desc);
      if (id) idForDesc.set(desc, id);
      await ensurePlaceholder(desc, env);
    }),
  );

  const today = new Date().toISOString().slice(0, 10);
  // Deduplicate by merchant id — multiple raw descriptions can normalize to the
  // same id (e.g. "STARBUCKS #1234" and "STARBUCKS #5678" → same hash).
  // Plaid rejects the batch if any two items share an id.
  const seenIds = new Set<string>();
  const requests: EnrichRequestItem[] = inline
    .filter((desc) => idForDesc.has(desc))
    .reduce<EnrichRequestItem[]>((acc, desc) => {
      const id = idForDesc.get(desc)!;
      if (seenIds.has(id)) return acc;
      seenIds.add(id);
      const amountCents = opts.context?.amountByDesc?.get(desc);
      const amountMajor = amountCents != null ? Math.abs(amountCents) / 100 : 1.0;
      const direction: "INFLOW" | "OUTFLOW" =
        amountCents != null && amountCents < 0 ? "INFLOW" : "OUTFLOW";
      acc.push({
        id,
        description:        desc,
        amount_major_units: amountMajor,
        date_posted:        opts.context?.dateByDesc?.get(desc) ?? today,
        direction,
        iso_currency_code:  "USD",
      });
      return acc;
    }, []);
  if (requests.length === 0) return out;

  let responses: Awaited<ReturnType<typeof enrichBatch>>;
  const callStart = Date.now();
  try {
    responses = await enrichBatch(requests, env);
  } catch (err) {
    log.warn("inline_enrich_failed", { err });
    return out;
  }
  if (responses.length === 0) return out;

  const descById = new Map<string, string>();
  for (const [desc, id] of idForDesc) descById.set(id, desc);

  const elapsedMs = Date.now() - callStart;
  const writes: Array<ReturnType<CompoundEnv["DB_CACHE"]["prepare"]>> = [];
  for (const r of responses) {
    const desc = descById.get(r.id);
    if (!desc) continue;
    if (r.ok && r.data) {
      const d = r.data;
      writes.push(
        env.DB_CACHE
          .prepare(
            `UPDATE merchant_intelligence SET
               clean_merchant_name    = ?,
               logo_url               = ?,
               brand_logo_url         = ?,
               website                = ?,
               category_hint          = ?,
               category_hint_detail   = ?,
               mcc                    = ?,
               counterparty_name      = ?,
               counterparty_type      = ?,
               entity_id              = ?,
               counterparty_entity_id = ?,
               enrich_status          = 'ok',
               enrich_error           = NULL,
               enriched_at            = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
               updated_at             = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?`,
          )
          .bind(
            d.cleanMerchantName     ?? null,
            d.logoUrl               ?? null,
            d.brandLogoUrl          ?? null,
            d.website               ?? null,
            d.categoryHint          ?? null,
            d.categoryHintDetail    ?? null,
            d.mcc                   ?? null,
            d.counterpartyName      ?? null,
            d.counterpartyType      ?? null,
            d.entityId              ?? null,
            d.counterpartyEntityId  ?? null,
            r.id,
          ),
      );
      writes.push(
        env.DB_CACHE
          .prepare(
            `INSERT INTO merchant_intelligence_audit
               (id, merchant_id, outcome, latency_ms, cost_cents)
             VALUES (?, ?, 'ok', ?, ?)`,
          )
          .bind(crypto.randomUUID(), r.id, Math.round(elapsedMs / responses.length), 0.2),
      );
      // Reflect into the returned map so the caller sees the new data
      // without a re-query.
      out.set(desc, {
        id:                   r.id,
        cleanMerchantName:    d.cleanMerchantName    ?? null,
        logoUrl:              d.logoUrl              ?? null,
        brandLogoUrl:         d.brandLogoUrl         ?? null,
        website:              d.website              ?? null,
        categoryHint:         d.categoryHint         ?? null,
        categoryHintDetail:   d.categoryHintDetail   ?? null,
        mcc:                  d.mcc                  ?? null,
        counterpartyName:     d.counterpartyName     ?? null,
        counterpartyType:     d.counterpartyType     ?? null,
        entityId:             d.entityId             ?? null,
        counterpartyEntityId: d.counterpartyEntityId ?? null,
        enrichStatus:         "ok",
      });
    } else {
      writes.push(
        env.DB_CACHE
          .prepare(
            `UPDATE merchant_intelligence SET
               enrich_status = 'failed',
               enrich_error  = ?,
               updated_at    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?`,
          )
          .bind(r.error ?? "unknown", r.id),
      );
      writes.push(
        env.DB_CACHE
          .prepare(
            `INSERT INTO merchant_intelligence_audit
               (id, merchant_id, outcome, error, latency_ms, cost_cents)
             VALUES (?, ?, 'failed', ?, ?, 0)`,
          )
          .bind(crypto.randomUUID(), r.id, r.error ?? null, Math.round(elapsedMs / responses.length)),
      );
    }
  }
  if (writes.length > 0) {
    await env.DB_CACHE.batch(writes).catch((err) => {
      log.warn("inline_enrich_write_failed", { err });
    });
  }
  return out;
}

export async function ensurePlaceholder(
  rawDescription: string,
  env:            CompoundEnv,
): Promise<void> {
  const id = await merchantIdFor(rawDescription);
  if (!id) return;
  const normalized = normalizeMerchant(rawDescription);
  if (!normalized) return;
  await env.DB_CACHE
    .prepare(
      `INSERT OR IGNORE INTO merchant_intelligence
         (id, raw_description, normalized_key, enrich_status)
       VALUES (?, ?, ?, 'pending')`,
    )
    .bind(id, rawDescription.slice(0, 500), normalized)
    .run()
    .catch((err) => {
      // Best-effort. Cache miss shouldn't fail the sync.
      log.warn("ensure_placeholder_failed", { err });
    });
}
