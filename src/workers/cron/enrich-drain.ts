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
 */

import type { D1Database } from "@cloudflare/workers-types";
import { enrichBatch, type EnrichRequestItem } from "@/lib/plaid/enrich";
import type { CompoundEnv } from "@/lib/db/env";
import { allLedgerShards } from "@/lib/db/ledger";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.enrich-drain" });

/**
 * Per-run cap. $2 / 1,000 → 250 rows = $0.50/day max. Adjust upward
 * once we have real merchant volume + actual demand data; this is the
 * "you can't accidentally burn $50 overnight" guardrail.
 */
const DAILY_ENRICH_BUDGET = 250;

interface PendingRow {
  id:              string;
  raw_description: string;
  normalized_key:  string;
}

export async function runEnrichDrainCron(env: CompoundEnv): Promise<void> {
  const cache: D1Database = env.DB_CACHE;
  // Pull the highest-demand merchants first — rows with more hit_count
  // give the most cache-future-savings per enrich call.
  const { results } = await cache
    .prepare(
      `SELECT id, raw_description, normalized_key FROM merchant_intelligence
       WHERE enrich_status = 'pending'
       ORDER BY hit_count DESC, first_seen_at ASC
       LIMIT ?`,
    )
    .bind(DAILY_ENRICH_BUDGET)
    .all<PendingRow>();

  const rows = results ?? [];
  if (rows.length === 0) return;

  // Sample one real transaction per pending merchant so Enrich gets the
  // ACTUAL direction (INFLOW/OUTFLOW) + amount + date instead of the
  // hardcoded sentinel that used to mis-classify income merchants as
  // outflow. Sentinels still apply for merchants with no matching txn
  // (rare — placeholders are inserted from sync, so a sample usually
  // exists).
  const today = new Date().toISOString().slice(0, 10);
  type Sample = { amount: number; date: string };
  const sampleByDesc = new Map<string, Sample>();
  if (rows.length > 0) {
    const descs = rows.map((r) => r.raw_description);
    const ph = descs.map(() => "?").join(",");
    // Pull the most recent matching transaction per description. We
    // overfetch slightly (many rows can share a description) and dedup
    // in code — keeping the SQL simple beats a windowing function on D1.
    // Cross-user lookup — matches by merchant_name/name with no user_id
    // filter, so it must scan every ledger shard (one today). Per shard the
    // rows arrive date-DESC; merging across shards we keep the latest date so
    // the sampled direction reflects the freshest matching transaction.
    for (const ledger of allLedgerShards(env)) {
      const { results: txRows } = await ledger
        .prepare(
          `SELECT merchant_name, name, amount_cents, date
           FROM transactions
           WHERE (merchant_name IN (${ph}) OR name IN (${ph}))
           ORDER BY date DESC LIMIT ?`,
        )
        .bind(...descs, ...descs, rows.length * 5)
        .all<{ merchant_name: string | null; name: string; amount_cents: number; date: string }>();
      for (const tx of txRows ?? []) {
        const key = tx.merchant_name ?? tx.name;
        const existing = sampleByDesc.get(key);
        if (existing && existing.date >= tx.date) continue;
        sampleByDesc.set(key, { amount: tx.amount_cents / 100, date: tx.date });
      }
    }
  }

  const requests: EnrichRequestItem[] = rows.map((r) => {
    const sample = sampleByDesc.get(r.raw_description);
    // Plaid convention: positive amount_cents = outflow (spend),
    // negative = inflow (income/refund). When no sample exists we keep
    // the legacy sentinel so the call still succeeds.
    const direction: "INFLOW" | "OUTFLOW" =
      sample == null     ? "OUTFLOW"
      : sample.amount < 0 ? "INFLOW"
      : "OUTFLOW";
    return {
      id:                 r.id,
      description:        r.raw_description,
      amount_major_units: sample ? Math.abs(sample.amount) : 1.00,
      date_posted:        sample?.date ?? today,
      direction,
      iso_currency_code:  "USD",
    };
  });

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

  // ── Backfill transactions.merchant_entity_id + logo from the rows we
  //    just enriched.
  //
  // Why this exists: /transactions/sync only returns CHANGES from the
  // cursor — a transaction inserted before its merchant was enriched
  // would otherwise sit with NULL entity_id forever, since Plaid won't
  // re-emit unchanged rows. After every successful Enrich call we
  // propagate the new fields to any historical transaction whose
  // merchant_name OR name equals the raw_description that triggered
  // the enrich, gated by `merchant_entity_id IS NULL` so we don't churn
  // already-populated rows. Equality match keeps the UPDATE cheap (no
  // LIKE scans).
  const shards = allLedgerShards(env);
  const okResponses = responses.filter(
    (r): r is typeof r & { data: NonNullable<typeof r.data> } => r.ok && !!r.data,
  );
  if (okResponses.length > 0) {
    const rowsById = new Map(rows.map((r) => [r.id, r]));
    let propagated = 0;
    for (const r of okResponses) {
      const row = rowsById.get(r.id);
      if (!row) continue;
      const d = r.data;
      // Only propagate when we have something to write — otherwise the
      // UPDATE wastes a round-trip on a no-op.
      if (!d.entityId && !d.counterpartyEntityId && !d.logoUrl && !d.brandLogoUrl && !d.cleanMerchantName) continue;
      const logoUrl = d.logoUrl ?? d.brandLogoUrl ?? null;
      // Also propagate Enrich's clean merchant name (e.g. "Amazon") so
      // the UI can display it in place of "AMZN MKTP US*1A2B3". Only
      // overwrites the prior value when we have a clean name to write —
      // a user who later overrides the display name (future feature)
      // still wins because that'd be a separate column.
      //
      // Cross-user backfill (matched by merchant_name, no user_id) — the
      // matching transactions can live on any shard, so run on every one.
      for (const ledger of shards) {
        const res = await ledger
          .prepare(
            `UPDATE transactions SET
               merchant_entity_id        = COALESCE(merchant_entity_id, ?),
               counterparty_entity_id    = COALESCE(counterparty_entity_id, ?),
               merchant_logo_url         = COALESCE(merchant_logo_url, ?),
               merchant_name_normalized  = COALESCE(?, merchant_name_normalized),
               updated_at                = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE merchant_entity_id IS NULL
               AND (merchant_name = ? OR (merchant_name IS NULL AND name = ?))`,
          )
          .bind(
            d.entityId             ?? null,
            d.counterpartyEntityId ?? null,
            logoUrl,
            d.cleanMerchantName    ?? null,
            row.raw_description,
            row.raw_description,
          )
          .run();
        propagated += res.meta?.changes ?? 0;
      }
    }
    if (propagated > 0) {
      log.info("entity_ids_propagated", { rows: propagated });
    }
  }

  log.info("processed", { rows: responses.length, elapsedMs });
}
