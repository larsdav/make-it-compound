/**
 * Regression: syncInvestmentHoldings must honor the `disconnected` is TERMINAL
 * invariant (2026-06-22 disconnect fix, specs/plaid-integration.md).
 *
 * Plaid keeps delivering already-queued HOLDINGS webhooks for minutes after
 * /item/remove (indefinitely if removal failed/returned ITEM_NOT_FOUND), so a
 * removed Item must never re-sync (no billable holdings call, no stale
 * re-ingest, no last_synced_at re-stamp). This mirrors the guard on
 * syncRecurringStreams (recurring.ts).
 *
 * Plaid client + decryption are mocked at module level (no network/crypto).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const mockHoldingsGet = jest.fn();
jest.mock("@/lib/plaid", () => ({
  createPlaidClient: () => ({ investmentsHoldingsGet: mockHoldingsGet }),
  callPlaid:         async (fn: () => Promise<unknown>) => fn(),
  classifyPlaidError: (err: unknown) => {
    const e = err as { response?: { data?: { error_code?: string } } };
    return { errorCode: e?.response?.data?.error_code, category: "other", userMessage: "x" };
  },
}));
jest.mock("@/lib/encryption", () => ({
  decryptStoredPlaidAccessToken: (s: string) => `decrypted:${s}`,
}));
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));
jest.mock("@/lib/household", () => ({
  getHouseholdKey: jest.fn().mockResolvedValue({ householdId: null }),
}));
const mockIsPlusTier = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...a: unknown[]) => mockIsPlusTier(...a),
}));

import { syncInvestmentHoldings } from "@/lib/plaid/investments";

type EnvArg = Parameters<typeof syncInvestmentHoldings>[1];

beforeEach(() => {
  jest.clearAllMocks();
  env.PLAID_INVESTMENTS_ENABLED = "true";
  mockIsPlusTier.mockResolvedValue(true);
  for (const db of [env.DB_CORE, env.DB_LEDGER]) {
    db.prepare.mockClear();
    db._stmt.bind.mockClear();
    db._stmt.first.mockReset().mockResolvedValue(null);
    db._stmt.all.mockReset().mockResolvedValue({ results: [], meta: {}, success: true });
    db._stmt.run.mockReset().mockResolvedValue({ success: true, meta: { changes: 0 } });
  }
});

describe("syncInvestmentHoldings — disconnected-item guard", () => {
  it("scopes the item lookup with `status != 'disconnected'` and no-ops when filtered out", async () => {
    // A disconnected item is filtered out by the SQL guard → no row returned.
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);

    const stats = await syncInvestmentHoldings("removed-item", env as unknown as EnvArg);

    expect(stats).toEqual({ added: 0, updated: 0, skipped: 0 });
    // No billable /investments/holdings/get for a filtered-out (disconnected) item.
    expect(mockHoldingsGet).not.toHaveBeenCalled();

    // The lookup SQL must carry the guard so a disconnected row can never load.
    const lookupSql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(lookupSql).toContain("plaid_items");
    expect(lookupSql).toContain("status != 'disconnected'");
  });

  it("re-stamps last_synced_at only for non-disconnected items (UPDATE carries the guard)", async () => {
    // Happy path (no holdings) so the terminal last_synced_at UPDATE runs.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: "row-1", user_id: "user-1", item_id: "item-1", access_token_encrypted: "enc:v1:fake",
    });
    mockHoldingsGet.mockResolvedValueOnce({
      data: { accounts: [{ account_id: "plaid-acct-1" }], holdings: [], securities: [] },
    });
    env.DB_CORE._stmt.all.mockResolvedValueOnce({
      results: [{ id: "local-acct-1", plaid_account_id: "plaid-acct-1" }], meta: {}, success: true,
    });

    await syncInvestmentHoldings("item-1", env as unknown as EnvArg);

    const updateSql = env.DB_CORE.prepare.mock.calls
      .map((c) => c[0] as string)
      .find((sql) => sql.includes("UPDATE plaid_items SET") && sql.includes("last_synced_at"));
    expect(updateSql).toBeDefined();
    expect(updateSql).toContain("status != 'disconnected'");
  });
});
