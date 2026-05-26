/**
 * Enrich-drain cron — drains `merchant_intelligence` rows in
 * 'pending' status by calling Plaid Enrich and writing back the
 * cleaned data. Scheduled inside the daily-cron dispatcher
 * (`src/workers/queue-consumer.ts`) at 09:00 UTC.
 *
 * Cost shape: at $2 per 1000 enrich calls, we cap each run at
 * `DAILY_ENRICH_BUDGET` rows so a backlog doesn't surprise-bill
 * the account. The remaining 'pending' rows sit until the next
 * run.
 *
 * Status until Plaid Enrich is licensed: this cron is wired but
 * `enrichBatch` is a no-op when `PLAID_ENRICH_ENABLED !== "true"`,
 * so every run drains zero rows. That's intentional — we want the
 * scaffolding live so flipping the flag is the only change needed
 * to start enriching.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { enrichBatch, type EnrichRequestItem } from "@/lib/plaid/enrich";
import type { CompoundEnv } from "@/lib/db/env";

/**
 * Per-run cap. $2 / 1,000 → 250 rows = $0.50/day max. Adjust upward
 * once we have real merchant volume + actual demand data; this is the
 * "you can't accidentally burn $50 overnight" guardrail.
 */
const DAILY_ENRICH_BUDGET = 250;

interface PendingRow {
  id:              string;
  raw_description: string;
}

export async function runEnrichDrainCron(env: CompoundEnv): Promise<void> {
  if (env.PLAID_ENRICH_ENABLED !== "true") {
    // Nothing to do — the cache layer is inserting placeholder rows in
    // 'disabled' status so we can still see demand. They'll flip to
    // 'pending' the moment the env var is set, then this cron picks
    // them up.
    return;
  }

  const cache: D1Database = env.DB_CACHE;
  // Pull the highest-demand merchants first — rows with more hit_count
  // give the most cache-future-savings per enrich call.
  const { results } = await cache
    .prepare(
      `SELECT id, raw_description FROM merchant_intelligence
       WHERE enrich_status = 'pending'
       ORDER BY hit_count DESC, first_seen_at ASC
       LIMIT ?`,
    )
    .bind(DAILY_ENRICH_BUDGET)
    .all<PendingRow>();

  const rows = results ?? [];
  if (rows.length === 0) return;

  // Plaid wants amount + date + direction even when the call is purely
  // for merchant intelligence. Use neutral defaults — the cache row is
  // about the MERCHANT, not the specific transaction that triggered it.
  // Plaid uses the description as the primary signal anyway.
  const today    = new Date().toISOString().slice(0, 10);
  const requests: EnrichRequestItem[] = rows.map((r) => ({
    id:                  r.id,
    description:         r.raw_description,
    amount_major_units:  1.00,          // sentinel — enrich uses description
    date_posted:         today,
    direction:           "OUTFLOW",
    iso_currency_code:   "USD",
  }));

  const startedAt = Date.now();
  const responses = await enrichBatch(requests, env);
  const elapsedMs = Date.now() - startedAt;

  // Write back the results + audit row per call. Run as a batch for
  // atomicity-ish (D1 batch is sequential but single round-trip).
  if (responses.length === 0) return;

  const auditId = (): string => crypto.randomUUID();
  await cache.batch(
    responses.flatMap((r) => {
      if (r.ok && r.data) {
        const d = r.data;
        return [
          cache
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
          cache
            .prepare(
              `INSERT INTO merchant_intelligence_audit
                 (id, merchant_id, outcome, latency_ms, cost_cents)
               VALUES (?, ?, 'ok', ?, ?)`,
            )
            .bind(auditId(), r.id, Math.round(elapsedMs / responses.length), 0.2 /* cents */),
        ];
      } else {
        return [
          cache
            .prepare(
              `UPDATE merchant_intelligence SET
                 enrich_status = 'failed',
                 enrich_error  = ?,
                 updated_at    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id = ?`,
            )
            .bind(r.error ?? "unknown", r.id),
          cache
            .prepare(
              `INSERT INTO merchant_intelligence_audit
                 (id, merchant_id, outcome, error, latency_ms, cost_cents)
               VALUES (?, ?, 'failed', ?, ?, 0)`,
            )
            .bind(auditId(), r.id, r.error ?? null, Math.round(elapsedMs / responses.length)),
        ];
      }
    }),
  );

  console.log(`[enrich-drain] processed ${responses.length} rows in ${elapsedMs}ms`);
}
