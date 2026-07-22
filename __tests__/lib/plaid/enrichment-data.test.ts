/**
 * Plaid enrichment capture — lib/plaid/sync.ts (migration 0140).
 *
 * buildEnrichmentData is the pure, exported extraction of the JSON-blob
 * builder used by upsertTransactions (which needs a full D1-backed pipeline
 * to exercise directly — see upsert-ai-skip.test.ts's header for the same
 * rationale). Queryable fields (location_city/region/country/lat/lon,
 * payment_channel, pfc_primary/detailed/confidence) are bound directly in
 * the INSERT and aren't covered here; this covers only what lands in the
 * enrichment_data blob (full counterparties[], location.address/postal_code/
 * store_number, the PFC icon url, transaction_type/code, website).
 */

import { buildEnrichmentData, type PlaidTx } from "@/lib/plaid/sync";
import { parseEnrichmentBlob } from "@/lib/plaid/enrichment-blob";

function baseTx(overrides: Partial<PlaidTx> = {}): PlaidTx {
  return {
    transaction_id: "tx-1",
    account_id: "acct-1",
    amount: 72.1,
    iso_currency_code: "USD",
    date: "2023-09-24",
    name: "PURCHASE WM SUPERCENTER #1700",
    pending: false,
    ...overrides,
  };
}

describe("buildEnrichmentData", () => {
  it("returns null when the transaction has no enrichment data at all", () => {
    expect(buildEnrichmentData(baseTx())).toBeNull();
  });

  it("captures the full counterparties array, mapped to camelCase", () => {
    const json = buildEnrichmentData(baseTx({
      counterparties: [
        {
          name: "DoorDash", type: "marketplace", logo_url: "https://logos/doordash.png",
          website: "doordash.com", entity_id: "ent-dd", confidence_level: "HIGH",
        },
        {
          name: "Burger King", type: "merchant", logo_url: "https://logos/bk.png",
          website: "burgerking.com", entity_id: "ent-bk", confidence_level: "VERY_HIGH",
        },
      ],
    }));
    expect(json).not.toBeNull();
    const parsed = JSON.parse(json!);
    expect(parsed.counterparties).toEqual([
      { name: "DoorDash", type: "marketplace", logoUrl: "https://logos/doordash.png", website: "doordash.com", entityId: "ent-dd", confidenceLevel: "HIGH" },
      { name: "Burger King", type: "merchant", logoUrl: "https://logos/bk.png", website: "burgerking.com", entityId: "ent-bk", confidenceLevel: "VERY_HIGH" },
    ]);
  });

  it("omits an empty counterparties array (never an empty [] in the blob)", () => {
    const json = buildEnrichmentData(baseTx({ counterparties: [] }));
    expect(json).toBeNull();
  });

  it("captures location.address/postal_code/store_number but not city/region (those are real columns)", () => {
    const json = buildEnrichmentData(baseTx({
      location: {
        address: "13425 Community Rd", city: "Poway", region: "CA",
        postal_code: "92064", country: "US", lat: 32.959068, lon: -117.037666,
        store_number: "1700",
      },
    }));
    const parsed = JSON.parse(json!);
    expect(parsed).toEqual({
      address: "13425 Community Rd",
      postalCode: "92064",
      storeNumber: "1700",
    });
  });

  it("captures pfc icon url, transaction_type, transaction_code, and website", () => {
    const json = buildEnrichmentData(baseTx({
      personal_finance_category_icon_url: "https://icons/general-merch.png",
      transaction_type: "place",
      transaction_code: "adjustment",
      website: "walmart.com",
    }));
    const parsed = JSON.parse(json!);
    expect(parsed).toEqual({
      pfcIconUrl: "https://icons/general-merch.png",
      transactionType: "place",
      transactionCode: "adjustment",
      website: "walmart.com",
    });
  });

  it("combines every source into one blob", () => {
    const json = buildEnrichmentData(baseTx({
      location: { store_number: "1700" },
      counterparties: [{ name: "Walmart", type: "merchant" }],
      website: "walmart.com",
    }));
    const parsed = JSON.parse(json!);
    expect(parsed.storeNumber).toBe("1700");
    expect(parsed.counterparties).toHaveLength(1);
    expect(parsed.website).toBe("walmart.com");
  });

  // Round-trip through the SHARED EnrichmentBlob type (2026-07-22) — the
  // writer (buildEnrichmentData) and the reader (parseEnrichmentBlob, used by
  // the transaction-detail read) are pinned to one shape. A field rename on
  // either side breaks this test instead of silently degrading to null in
  // the detail UI.
  it("round-trips: parseEnrichmentBlob reads back exactly what buildEnrichmentData wrote", () => {
    const json = buildEnrichmentData(baseTx({
      location: { address: "13425 Community Rd", postal_code: "92064", store_number: "1700" },
      counterparties: [
        {
          name: "DoorDash", type: "marketplace", logo_url: "https://logos/doordash.png",
          website: "doordash.com", entity_id: "ent-dd", confidence_level: "HIGH",
        },
      ],
      personal_finance_category_icon_url: "https://icons/general-merch.png",
      transaction_type: "digital",
      transaction_code: "purchase",
      website: "doordash.com",
    }));
    const blob = parseEnrichmentBlob(json);
    expect(blob).toEqual({
      address: "13425 Community Rd",
      postalCode: "92064",
      storeNumber: "1700",
      counterparties: [{
        name: "DoorDash", type: "marketplace", logoUrl: "https://logos/doordash.png",
        website: "doordash.com", entityId: "ent-dd", confidenceLevel: "HIGH",
      }],
      pfcIconUrl: "https://icons/general-merch.png",
      transactionType: "digital",
      transactionCode: "purchase",
      website: "doordash.com",
    });
  });

  it("parseEnrichmentBlob degrades to null on null/malformed input", () => {
    expect(parseEnrichmentBlob(null)).toBeNull();
    expect(parseEnrichmentBlob("not json {")).toBeNull();
  });
});
