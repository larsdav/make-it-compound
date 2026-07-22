/**
 * The `transactions.enrichment_data` JSON blob (migration 0140) — ONE shape,
 * shared by the writer and every reader.
 *
 * Writer:  buildEnrichmentData (lib/plaid/sync.ts) — snake_case Plaid payload
 *          fields in, this camelCase shape out.
 * Readers: parseEnrichmentBlob below (transaction detail read,
 *          lib/transactions/detail.ts).
 *
 * Before this module the writer and reader each declared the shape
 * independently; a field rename on one side failed silently to `null` on the
 * other. Pinned by the round-trip test in
 * __tests__/lib/plaid/enrichment-data.test.ts.
 */

export interface EnrichmentBlobCounterparty {
  name?:            string | null;
  type?:            string | null;
  logoUrl?:         string | null;
  website?:         string | null;
  entityId?:        string | null;
  confidenceLevel?: string | null;
}

export interface EnrichmentBlob {
  address?:         string | null;
  postalCode?:      string | null;
  storeNumber?:     string | null;
  counterparties?:  EnrichmentBlobCounterparty[];
  pfcIconUrl?:      string | null;
  transactionType?: string | null;
  transactionCode?: string | null;
  website?:         string | null;
}

/** Tolerant parse — a malformed/legacy blob degrades to `null`, never throws. */
export function parseEnrichmentBlob(raw: string | null): EnrichmentBlob | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as EnrichmentBlob;
  } catch {
    return null;
  }
}
