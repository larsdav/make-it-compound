/**
 * Plaid Enrich client.
 *
 * Provides cleaned merchant data — logo, brand, category, counterparty,
 * MCC — for a batch of raw transaction descriptions. Used by the
 * merchant_intelligence cache layer (lib/merchants/intelligence.ts) to
 * fill cache misses asynchronously.
 *
 * Status
 * ──────
 * This module ships with the API contract + retry + telemetry shape in
 * place but the actual fetch is gated on `PLAID_ENRICH_ENABLED === "true"`.
 * In every environment without that env var set, `enrichBatch` is a
 * no-op that returns an empty array — the cache layer still serves
 * hits from D1, just doesn't populate new rows. Flip the env var when
 * the Plaid Enrich product is licensed for the account and the unit
 * cost is acceptable.
 *
 * Plaid Enrich endpoint reference (as of 2026-05-26):
 *   POST /transactions/enrich
 *   Auth: client_id + secret (sandbox/development/production env-keyed)
 *   Body: { account_type, transactions: [{ id, description, amount,
 *           date_posted, direction, iso_currency_code }, ... ] }
 *   Response: { enriched_transactions: [{ id, enrichments: {...} }, ...] }
 *   Pricing: $2.00 per 1,000 enrich calls at consumer tier.
 *
 * Batches up to 100 per call (Plaid's documented max). Caller is
 * responsible for batching; this module accepts a flat list and dispatches.
 */

import type { CompoundEnv } from "@/lib/db/env";

const PLAID_ENRICH_ENDPOINT = "/transactions/enrich";
const PLAID_BATCH_MAX        = 100;

export interface EnrichRequestItem {
  /** The merchant_intelligence row id (SHA-256 prefix of the normalized
   *  description). Used to correlate the response back to the cache. */
  id:                  string;
  description:         string;
  /** Raw transaction amount in MAJOR units (dollars), per Plaid's API.
   *  The caller converts from cents. */
  amount_major_units:  number;
  date_posted:         string;        // ISO YYYY-MM-DD
  /** "INFLOW" = money in (credits, deposits). "OUTFLOW" = money out. */
  direction:           "INFLOW" | "OUTFLOW";
  iso_currency_code?:  string;
}

export interface EnrichResultItem {
  id:                  string;
  ok:                  boolean;
  error?:              string;
  data?: {
    cleanMerchantName?:    string;
    logoUrl?:              string;
    brandLogoUrl?:         string;
    website?:              string;
    categoryHint?:         string;
    categoryHintDetail?:   string;
    mcc?:                  string;
    counterpartyName?:     string;
    counterpartyType?:     string;
    /** Plaid's stable merchant entity id. Cross-Item, cross-description.
     *  This is the value the categorization rules key on (migration 0024). */
    entityId?:             string;
    /** For pass-through merchants (Venmo, Zelle, Cash App, PayPal) this
     *  is the actual recipient's entity id. Lets a rule say "Venmo +
     *  Daycare LLC → Childcare" without binding to a specific amount. */
    counterpartyEntityId?: string;
  };
}

/**
 * Wraps the Plaid Enrich call. Returns one result per input item,
 * preserving order. Failures are per-item; an entire batch never fails
 * — caller can rely on the array length matching the input.
 *
 * No-ops with an empty result set when `PLAID_ENRICH_ENABLED !== "true"`
 * or when credentials are missing. The cache layer treats absent
 * results as "still pending" and tries again on the next sync.
 */
export async function enrichBatch(
  items: EnrichRequestItem[],
  env:   CompoundEnv,
): Promise<EnrichResultItem[]> {
  if (items.length === 0) return [];
  if (env.PLAID_ENRICH_ENABLED !== "true") return [];

  const clientId = env.PLAID_CLIENT_ID;
  const secret   = env.PLAID_SECRET;
  if (!clientId || !secret) {
    console.warn("[plaid-enrich] credentials missing despite PLAID_ENRICH_ENABLED=true; skipping");
    return [];
  }

  // Plaid environment URL — production by default; sandbox/development
  // share the same client_id but different endpoint hosts. The codebase
  // already runs against production-plaid for Transactions, so reuse
  // that. If you flip to sandbox for testing, change the base url here.
  const base = "https://production.plaid.com";

  const out: EnrichResultItem[] = [];

  // Slice into Plaid's documented per-call max. Each slice is one HTTP
  // round-trip; we run them sequentially to keep rate-limit headroom
  // (Plaid throttles enrich at ~600/min on the consumer tier).
  for (let offset = 0; offset < items.length; offset += PLAID_BATCH_MAX) {
    const slice = items.slice(offset, offset + PLAID_BATCH_MAX);
    const body  = {
      client_id:     clientId,
      secret,
      account_type:  "depository",
      transactions:  slice.map((t) => ({
        id:                  t.id,
        description:         t.description,
        amount:              t.amount_major_units,
        date_posted:         t.date_posted,
        direction:           t.direction,
        iso_currency_code:   t.iso_currency_code ?? "USD",
      })),
    };

    try {
      const res = await fetch(`${base}${PLAID_ENRICH_ENDPOINT}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body:    JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as
        | { enriched_transactions?: PlaidEnrichResponseTxn[]; error_code?: string; error_message?: string }
        | null;

      if (!res.ok || !json) {
        // Whole-batch failure (auth, rate limit, network). Mark each
        // item failed so the caller doesn't infinitely retry without
        // backoff.
        const reason = json?.error_message ?? `HTTP ${res.status}`;
        for (const t of slice) out.push({ id: t.id, ok: false, error: reason });
        continue;
      }

      const byId = new Map<string, PlaidEnrichResponseTxn>();
      for (const r of json.enriched_transactions ?? []) byId.set(r.id, r);

      for (const t of slice) {
        const r = byId.get(t.id);
        if (!r) { out.push({ id: t.id, ok: false, error: "no_response_item" }); continue; }
        const e = r.enrichments;
        // First counterparty is the most relevant for categorization
        // (Plaid orders by confidence). Capture both its name AND its
        // entity_id — the entity_id is the stable rule key, the name is
        // for the UI badge.
        const cp = e?.counterparties?.[0];
        out.push({
          id: t.id,
          ok: true,
          data: {
            cleanMerchantName:    e?.merchant_name ?? undefined,
            logoUrl:              e?.logo_url ?? undefined,
            brandLogoUrl:         e?.brand_logo_url ?? undefined,
            website:              e?.website ?? undefined,
            categoryHint:         e?.personal_finance_category?.primary ?? undefined,
            categoryHintDetail:   e?.personal_finance_category?.detailed ?? undefined,
            mcc:                  e?.mcc ?? undefined,
            counterpartyName:     cp?.name ?? undefined,
            counterpartyType:     cp?.type ?? undefined,
            entityId:             e?.entity_id ?? undefined,
            counterpartyEntityId: cp?.entity_id ?? undefined,
          },
        });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : "fetch_failed";
      for (const t of slice) out.push({ id: t.id, ok: false, error: reason });
    }
  }

  return out;
}

// ── Plaid response typing (subset of the full Enrich shape) ────────────
interface PlaidEnrichResponseTxn {
  id: string;
  enrichments?: {
    merchant_name?: string;
    entity_id?:     string;
    logo_url?:      string;
    brand_logo_url?: string;
    website?:       string;
    mcc?:           string;
    personal_finance_category?: { primary?: string; detailed?: string };
    counterparties?: Array<{ name?: string; type?: string; entity_id?: string }>;
  };
}
