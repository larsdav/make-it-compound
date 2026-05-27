/**
 * Tests for the bounded inline-fill path in lib/merchants/intelligence.ts.
 *
 * The Plaid sync calls `lookupManyWithInlineFill` to populate cache misses
 * synchronously so the SAME sync run can use Enrich's PFC for round-2
 * system-category detection and entity-keyed rule matching. The contract:
 *
 *   1. When PLAID_ENRICH_ENABLED is "true", misses get a real Enrich call.
 *   2. When disabled, no API call fires — just placeholder inserts.
 *   3. Inline calls are capped per sync; overflow falls back to placeholders.
 *   4. Successful enrich rows are reflected into the returned map AND
 *      written back to merchant_intelligence.
 *   5. Failed responses still write a 'failed' status (so the drain cron
 *      doesn't keep retrying immediately).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

// Mock the Plaid Enrich client — every test sets the return value.
jest.mock("@/lib/plaid/enrich", () => ({
  enrichBatch: jest.fn(),
}));

import { lookupManyWithInlineFill, merchantIdFor } from "@/lib/merchants/intelligence";
import { enrichBatch } from "@/lib/plaid/enrich";

const mockEnrich = enrichBatch as jest.MockedFunction<typeof enrichBatch>;

beforeEach(() => {
  mockEnrich.mockReset();
  // Sensible default — empty response means "no enriched data", and the
  // function returns the existing map without crashing.
  mockEnrich.mockResolvedValue([]);
});

describe("lookupManyWithInlineFill — disabled", () => {
  it("does not call enrichBatch when PLAID_ENRICH_ENABLED is unset", async () => {
    const env = createMockEnv();
    env.PLAID_ENRICH_ENABLED = undefined;
    env.DB_CACHE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

    const out = await lookupManyWithInlineFill(
      ["STARBUCKS #4421"],
      env as unknown as Parameters<typeof lookupManyWithInlineFill>[1],
    );

    expect(mockEnrich).not.toHaveBeenCalled();
    expect(out.size).toBe(0);
    const sqls = env.DB_CACHE.prepare.mock.calls.map((c) => c[0] as string);
    expect(sqls.some((s) => /INSERT OR IGNORE INTO merchant_intelligence/.test(s))).toBe(true);
  });
});

describe("lookupManyWithInlineFill — enabled", () => {
  it("calls enrichBatch for misses and reflects results into the returned map", async () => {
    const env = createMockEnv();
    env.PLAID_ENRICH_ENABLED = "true";
    env.DB_CACHE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

    // Capture the id we'll send to Enrich, then echo it back in the response.
    mockEnrich.mockImplementation(async (items) =>
      items.map((it) => ({
        id: it.id,
        ok: true,
        data: {
          cleanMerchantName: "Starbucks",
          categoryHint:      "FOOD_AND_DRINK",
          categoryHintDetail:"FOOD_AND_DRINK_COFFEE",
          entityId:          "ent-sbux",
        },
      })),
    );

    const out = await lookupManyWithInlineFill(
      ["STARBUCKS #4421"],
      env as unknown as Parameters<typeof lookupManyWithInlineFill>[1],
      { maxInlineCalls: 50 },
    );

    expect(mockEnrich).toHaveBeenCalledTimes(1);
    const sentRequests = mockEnrich.mock.calls[0]![0];
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]!.description).toBe("STARBUCKS #4421");
    // Map reflects the enriched data — this is the whole point of inline-fill.
    const intel = out.get("STARBUCKS #4421");
    expect(intel?.categoryHint).toBe("FOOD_AND_DRINK");
    expect(intel?.categoryHintDetail).toBe("FOOD_AND_DRINK_COFFEE");
    expect(intel?.entityId).toBe("ent-sbux");
    expect(intel?.enrichStatus).toBe("ok");
    expect(env.DB_CACHE.batch).toHaveBeenCalled();
  });

  it("caps inline enrich calls at maxInlineCalls — overflow gets placeholders only", async () => {
    const env = createMockEnv();
    env.PLAID_ENRICH_ENABLED = "true";
    env.DB_CACHE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

    const descs = Array.from({ length: 60 }, (_, i) => `MERCHANT-${i}`);
    await lookupManyWithInlineFill(
      descs,
      env as unknown as Parameters<typeof lookupManyWithInlineFill>[1],
      { maxInlineCalls: 10 },
    );

    expect(mockEnrich).toHaveBeenCalledTimes(1);
    const sentRequests = mockEnrich.mock.calls[0]![0];
    expect(sentRequests.length).toBeLessThanOrEqual(10);
  });

  it("writes a 'failed' status on failed enrich responses", async () => {
    const env = createMockEnv();
    env.PLAID_ENRICH_ENABLED = "true";
    env.DB_CACHE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
    mockEnrich.mockImplementation(async (items) =>
      items.map((it) => ({ id: it.id, ok: false, error: "rate_limited" })),
    );

    await lookupManyWithInlineFill(
      ["FOO"],
      env as unknown as Parameters<typeof lookupManyWithInlineFill>[1],
    );

    // The write batch is queued through env.DB_CACHE.batch; the statements
    // are constructed via prepare on DB_CACHE directly (not _stmt).
    const sqls = env.DB_CACHE.prepare.mock.calls.map((c) => c[0] as string);
    expect(sqls.some((s) => /enrich_status\s*=\s*'failed'/.test(s))).toBe(true);
  });

  it("does not re-enrich rows already in 'ok' status", async () => {
    const env = createMockEnv();
    env.PLAID_ENRICH_ENABLED = "true";
    const id = await merchantIdFor("STARBUCKS #4421");
    expect(id).toBeTruthy();
    // Return a cache row keyed by the REAL computed id so lookupMany merges it
    // into the returned map and the helper sees status='ok'.
    env.DB_CACHE._stmt.all.mockResolvedValue({
      results: [
        {
          id,
          clean_merchant_name: "Starbucks",
          logo_url: null,
          brand_logo_url: null,
          website: null,
          category_hint: "FOOD_AND_DRINK",
          category_hint_detail: "FOOD_AND_DRINK_COFFEE",
          mcc: null,
          counterparty_name: null,
          counterparty_type: null,
          entity_id: "ent-sbux",
          counterparty_entity_id: null,
          enrich_status: "ok",
        },
      ],
      meta: {},
      success: true,
    });

    await lookupManyWithInlineFill(
      ["STARBUCKS #4421"],
      env as unknown as Parameters<typeof lookupManyWithInlineFill>[1],
    );

    expect(mockEnrich).not.toHaveBeenCalled();
  });
});
