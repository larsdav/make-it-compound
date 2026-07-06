/**
 * Tests for lib/plaid/investments.ts — holdings sync.
 *
 * Covers the high-risk paths:
 *   1. Feature flag gate: PLAID_INVESTMENTS_ENABLED !== "true" → no Plaid
 *      call + no D1 writes (cost-safety guarantee)
 *   2. Missing Plaid item → graceful no-op (not throw)
 *   3. PRODUCT_NOT_READY → return empty stats, retry on next webhook
 *   4. Happy path: insert new holding when no row exists, update when
 *      (account_id, plaid_security_id) already matches
 *   5. Zero/negative quantity holdings are skipped (closed positions)
 *   6. Missing account mapping (Plaid account_id not in our DB) skips
 *      the holding rather than crashing
 *
 * Plaid client + decryption are mocked at module level so the test runs
 * without network or crypto.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

// Plaid SDK + encryption are mocked. callPlaid just calls the supplied
// fn; createPlaidClient returns an object whose investmentsHoldingsGet
// is the test-controlled mock.
const mockHoldingsGet = jest.fn();
jest.mock("@/lib/plaid", () => ({
  createPlaidClient: () => ({ investmentsHoldingsGet: mockHoldingsGet }),
  callPlaid:         async (fn: () => Promise<unknown>) => fn(),
  classifyPlaidError: (err: unknown) => {
    const e = err as { response?: { data?: { error_code?: string } } };
    const code = e?.response?.data?.error_code;
    return { errorCode: code, category: "other", userMessage: "x" };
  },
}));
jest.mock("@/lib/encryption", () => ({
  decryptPlaidAccessToken:       (s: string) => `decrypted:${s}`,
  decryptStoredPlaidAccessToken: (s: string) => `decrypted:${s}`,
}));
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));
jest.mock("@/lib/household", () => ({
  getHouseholdKey: jest.fn().mockResolvedValue({ householdId: null }),
}));
// Holdings sync is Compound Plus-gated. Default to Plus so the sync-behavior
// tests run the real path; the gate has its own case below.
const mockIsPlusTier = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...a: unknown[]) => mockIsPlusTier(...a),
}));

import { syncInvestmentHoldings } from "@/lib/plaid/investments";

beforeEach(() => {
  jest.clearAllMocks();
  // Default: pretend env has investments enabled. Individual tests
  // override when they want to verify the gate.
  env.PLAID_INVESTMENTS_ENABLED = "true";
  mockIsPlusTier.mockResolvedValue(true);

  // Reset D1 mock chains.
  for (const db of [env.DB_CORE, env.DB_LEDGER]) {
    db.prepare.mockClear();
    db._stmt.bind.mockClear();
    db._stmt.first.mockReset().mockResolvedValue(null);
    db._stmt.all.mockReset().mockResolvedValue({ results: [], meta: {}, success: true });
    db._stmt.run.mockReset().mockResolvedValue({ success: true, meta: { changes: 0 } });
  }
});

describe("syncInvestmentHoldings — feature flag gating", () => {
  it("no-ops when PLAID_INVESTMENTS_ENABLED is not 'true'", async () => {
    env.PLAID_INVESTMENTS_ENABLED = undefined;
    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats).toEqual({ added: 0, updated: 0, skipped: 0 });
    expect(mockHoldingsGet).not.toHaveBeenCalled();
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("no-ops when PLAID_INVESTMENTS_ENABLED is explicitly 'false'", async () => {
    env.PLAID_INVESTMENTS_ENABLED = "false";
    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats).toEqual({ added: 0, updated: 0, skipped: 0 });
    expect(mockHoldingsGet).not.toHaveBeenCalled();
  });

  it("no-ops for a base-tier owner (live holdings are a Compound Plus feature)", async () => {
    // Item loads, but the owner is base tier → no billable Plaid call.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: "row-1", user_id: "user-1", item_id: "item-1",
      access_token_encrypted: "enc:v1:fake",
    });
    mockIsPlusTier.mockResolvedValueOnce(false);
    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats).toEqual({ added: 0, updated: 0, skipped: 0 });
    expect(mockIsPlusTier).toHaveBeenCalledWith("user-1", expect.anything());
    expect(mockHoldingsGet).not.toHaveBeenCalled();
  });
});

describe("syncInvestmentHoldings — error handling", () => {
  it("returns empty stats when the plaid_items row is missing", async () => {
    // DB_CORE.first() resolves to null → item not found.
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    const stats = await syncInvestmentHoldings("missing-item", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats).toEqual({ added: 0, updated: 0, skipped: 0 });
    expect(mockHoldingsGet).not.toHaveBeenCalled();
  });

  it("returns empty stats when Plaid responds PRODUCT_NOT_READY (initial pull not yet complete)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: "row-1", user_id: "user-1", item_id: "item-1",
      access_token_encrypted: "enc:v1:fake",
    });
    mockHoldingsGet.mockRejectedValueOnce({
      response: { data: { error_code: "PRODUCT_NOT_READY" } },
    });
    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats).toEqual({ added: 0, updated: 0, skipped: 0 });
    // No throw — caller can retry on the next webhook.
  });

  it("RE-throws non-PRODUCT_NOT_READY errors (real failure, not transient)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: "row-1", user_id: "user-1", item_id: "item-1",
      access_token_encrypted: "enc:v1:fake",
    });
    const err = { response: { data: { error_code: "INVALID_CREDENTIALS" } } };
    mockHoldingsGet.mockRejectedValueOnce(err);
    await expect(
      syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]),
    ).rejects.toBeDefined();
  });
});

describe("syncInvestmentHoldings — happy path", () => {
  function setupHappyPath(holdings: Array<Record<string, unknown>>, securities: Array<Record<string, unknown>>) {
    // 1) Load item.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id:                     "row-1",
      user_id:                "user-1",
      item_id:                "item-1",
      access_token_encrypted: "enc:v1:fake",
    });
    // 2) Plaid returns holdings + securities.
    mockHoldingsGet.mockResolvedValueOnce({
      data: {
        accounts: [{ account_id: "plaid-acct-1" }, { account_id: "plaid-acct-2" }],
        holdings,
        securities,
      },
    });
    // 3) Account map lookup.
    env.DB_CORE._stmt.all.mockResolvedValueOnce({
      results: [
        { id: "local-acct-1", plaid_account_id: "plaid-acct-1" },
        { id: "local-acct-2", plaid_account_id: "plaid-acct-2" },
      ],
      meta: {}, success: true,
    });
  }

  it("inserts a new holding when no existing row matches (account_id, security_id)", async () => {
    setupHappyPath(
      [{
        account_id:        "plaid-acct-1",
        security_id:       "sec-vtsax",
        quantity:          100.5,
        institution_price: 250.00,
        institution_value: 25125.00,
      }],
      [{ security_id: "sec-vtsax", ticker_symbol: "VTSAX", name: "Vanguard Total Stock", type: "etf" }],
    );
    // No existing holding for this (account, security) → insert path.
    env.DB_LEDGER._stmt.first.mockResolvedValue(null);

    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats.added).toBe(1);
    expect(stats.updated).toBe(0);

    // Verify the INSERT bound the right values — symbol uppercased, shares
    // preserved, price + value converted to cents.
    const insertCall = env.DB_LEDGER._stmt.bind.mock.calls.find(
      (args: unknown[]) => typeof args[5] === "number" && args[5] === 100.5,
    );
    // Bind order matches INSERT VALUES: id, user_id, household_id,
    // account_id, symbol, shares, plaid_security_id,
    // institution_price_cents, institution_value_cents, last_synced_at
    expect(insertCall).toBeDefined();
    expect(insertCall![4]).toBe("VTSAX");        // symbol
    expect(insertCall![7]).toBe(25000);          // institution_price_cents
    expect(insertCall![8]).toBe(2512500);        // institution_value_cents
  });

  it("updates an existing holding when (account_id, plaid_security_id) already matches", async () => {
    setupHappyPath(
      [{
        account_id:        "plaid-acct-1",
        security_id:       "sec-vtsax",
        quantity:          110.25,            // user added 9.75 shares
        institution_price: 260.00,            // price moved
        institution_value: 28665.00,
      }],
      [{ security_id: "sec-vtsax", ticker_symbol: "VTSAX", name: "Vanguard Total Stock", type: "etf" }],
    );
    // Existing holding for this (account, security) → update path. The sync now
    // prefetches existing rows in one .all() query keyed by
    // (internal account_id, plaid_security_id), so seed that instead of .first().
    env.DB_LEDGER._stmt.all.mockResolvedValueOnce({
      results: [{ id: "existing-holding-id", account_id: "local-acct-1", plaid_security_id: "sec-vtsax" }],
      meta: {}, success: true,
    });

    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats.added).toBe(0);
    expect(stats.updated).toBe(1);

    // UPDATE bound the right values — new shares + new price/value.
    const updateCall = env.DB_LEDGER._stmt.bind.mock.calls.find(
      (args: unknown[]) => typeof args[1] === "number" && args[1] === 110.25,
    );
    expect(updateCall).toBeDefined();
    expect(updateCall![0]).toBe("VTSAX");        // symbol
    expect(updateCall![2]).toBe(26000);          // institution_price_cents
    expect(updateCall![3]).toBe(2866500);        // institution_value_cents
  });

  it("skips holdings with zero or negative quantity (closed positions)", async () => {
    setupHappyPath(
      [
        { account_id: "plaid-acct-1", security_id: "sec-closed", quantity: 0,     institution_price: 100, institution_value: 0 },
        { account_id: "plaid-acct-1", security_id: "sec-active", quantity: 5,     institution_price: 50,  institution_value: 250 },
      ],
      [
        { security_id: "sec-closed", ticker_symbol: "OLD",  name: "Old Position",   type: "equity" },
        { security_id: "sec-active", ticker_symbol: "NEW",  name: "Active Holding", type: "equity" },
      ],
    );
    env.DB_LEDGER._stmt.first.mockResolvedValue(null);

    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats.added).toBe(1);     // only the active one
    expect(stats.skipped).toBe(1);   // closed position skipped
  });

  it("skips holdings whose Plaid account_id has no local mapping", async () => {
    setupHappyPath(
      [{
        // ghost-acct isn't in the local mapping returned above.
        account_id:        "ghost-acct",
        security_id:       "sec-x",
        quantity:          10,
        institution_price: 100,
        institution_value: 1000,
      }],
      [{ security_id: "sec-x", ticker_symbol: "X", name: "X", type: "equity" }],
    );
    env.DB_LEDGER._stmt.first.mockResolvedValue(null);

    const stats = await syncInvestmentHoldings("item-1", env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    expect(stats.added).toBe(0);
    expect(stats.skipped).toBe(1);
  });
});
