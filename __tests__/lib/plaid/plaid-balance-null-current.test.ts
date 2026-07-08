/**
 * Regression: applyAccountBalances (exercised via refreshAccountBalances) must
 * NOT clobber the canonical cached balance with $0 when Plaid returns a null
 * `current` balance.
 *
 * Plaid's balances.current is documented-nullable (some brokerage/liability
 * rows). accounts.current_balance_cents is canonical for every displayed
 * balance + net worth (specs/plaid-integration.md), so a null current must
 * preserve last-known-good — the UPDATE omits the column entirely, refreshing
 * only available + the sync timestamps. `available` keeps its prior null
 * semantics.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const mockAccountsBalanceGet = jest.fn();
jest.mock("@/lib/plaid", () => ({
  createPlaidClient:  () => ({ accountsBalanceGet: mockAccountsBalanceGet }),
  callPlaid:          async (fn: () => Promise<unknown>) => fn(),
  classifyPlaidError: () => ({ category: "other", userMessage: "x", errorCode: "X" }),
}));
jest.mock("@/lib/encryption", () => ({
  decryptStoredPlaidAccessToken: (s: string) => `decrypted:${s}`,
}));
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { refreshAccountBalances } from "@/lib/plaid/sync";

type EnvArg = Parameters<typeof refreshAccountBalances>[1];

beforeEach(() => {
  jest.clearAllMocks();
  env.DB_CORE.prepare.mockClear();
  env.DB_CORE.batch.mockClear().mockResolvedValue([]);
  env.DB_CORE._stmt.bind.mockClear();
  env.DB_CORE._stmt.first.mockReset().mockResolvedValue(null);
});

describe("applyAccountBalances — null Plaid current balance", () => {
  it("omits current_balance_cents when current is null, still writes current when present", async () => {
    // loadItem row.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: "row-1", user_id: "user-1", item_id: "item-1",
      access_token_encrypted: "enc:v1:fake", cursor: null, status: "active",
    });
    mockAccountsBalanceGet.mockResolvedValueOnce({
      data: {
        accounts: [
          { account_id: "acct-null", balances: { current: null, available: 123.45 } },
          { account_id: "acct-ok",   balances: { current: 100,  available: null   } },
        ],
      },
    });

    await refreshAccountBalances("item-1", env as unknown as EnvArg);

    // prepare/bind are called in lockstep: [0] loadItem SELECT, [1] acct-null
    // UPDATE, [2] acct-ok UPDATE — so prepare[i] aligns with bind[i].
    const sqls  = env.DB_CORE.prepare.mock.calls.map((c) => c[0] as string);
    const binds = env.DB_CORE._stmt.bind.mock.calls as unknown[][];

    // ── null-current account: current column omitted, available refreshed ──
    const nullIdx = binds.findIndex((b) => b.includes("acct-null"));
    expect(nullIdx).toBeGreaterThan(0);
    const nullBind = binds[nullIdx]!;
    expect(sqls[nullIdx]).not.toContain("current_balance_cents");
    expect(sqls[nullIdx]).toContain("available_balance_cents");
    // bind order: availableCents, now, userId, account_id
    expect(nullBind[0]).toBe(12345);   // 123.45 → cents
    expect(nullBind).toContain("user-1");

    // ── present-current account: current written, available null preserved ──
    const okIdx = binds.findIndex((b) => b.includes("acct-ok"));
    const okBind = binds[okIdx]!;
    expect(sqls[okIdx]).toContain("current_balance_cents");
    // bind order: currentCents, availableCents, now, userId, account_id
    expect(okBind[0]).toBe(10000);     // 100 → cents
    expect(okBind[1]).toBeNull();      // available null preserved
  });
});
