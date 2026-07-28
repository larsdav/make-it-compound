/**
 * Tests for lib/plaid/recurring.ts — the PLAID_RECURRING_ENABLED cost gate
 * AND the Compound Plus tier gate (2026-07-10).
 *
 * Recurring Transactions bills ~$0.15 per connected account/mo on top of the
 * transactions base, and the recurring product is INITIALIZED the first time
 * /transactions/recurring/get is called. Both gates are single choke points
 * every caller routes through (initial-link queue, RECURRING_* webhook,
 * onboarding workflow, manual /api/plaid/recurring/sync), so this verifies
 * they stop the Plaid call (and therefore the billing + product init) when
 * either is unsatisfied.
 *
 * Regression: the flag was documented (spec + migration 0062) but never
 * actually checked — the recurring product was unconditionally ON in prod with
 * no off-switch. This test fails on the old (gate-less) behavior.
 *
 * Plus gate (2026-07-10): bank-powered recurring/bill-stream detection became
 * a Compound Plus feature alongside Investments Holdings — a base-tier item
 * owner must never trigger the billable call even with the env flag on.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const mockRecurringGet = jest.fn();
const mockCreatePlaidClient = jest.fn(() => ({ transactionsRecurringGet: mockRecurringGet }));
jest.mock("@/lib/plaid", () => ({
  createPlaidClient: () => mockCreatePlaidClient(),
  callPlaid:         async (fn: () => Promise<unknown>) => fn(),
  classifyPlaidError: (err: unknown) => {
    const e = err as { response?: { data?: { error_code?: string } } };
    return { errorCode: e?.response?.data?.error_code, category: "other", userMessage: "x" };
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
// Recurring sync is Compound Plus-gated (2026-07-10), mirroring
// syncInvestmentHoldings. Default to Plus so the pre-existing flag-gate tests
// (and the new "still syncs for Plus" case) exercise the real post-gate path;
// the Plus-gate has its own describe block below.
const mockIsPlusTier = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...a: unknown[]) => mockIsPlusTier(...a),
}));

import { syncRecurringStreams } from "@/lib/plaid/recurring";

beforeEach(() => {
  jest.clearAllMocks();
  env.PLAID_RECURRING_ENABLED = "true";
  mockIsPlusTier.mockResolvedValue(true);
  for (const db of [env.DB_CORE, env.DB_LEDGER]) {
    db.prepare.mockClear();
    db._stmt.bind.mockClear();
    db._stmt.first.mockReset().mockResolvedValue(null);
    db._stmt.all.mockReset().mockResolvedValue({ results: [], meta: {}, success: true });
    db._stmt.run.mockReset().mockResolvedValue({ success: true, meta: { changes: 0 } });
  }
});

describe("syncRecurringStreams — PLAID_RECURRING_ENABLED cost gate", () => {
  it("no-ops (no Plaid call, no DB read) when the flag is unset", async () => {
    env.PLAID_RECURRING_ENABLED = undefined;
    const stats = await syncRecurringStreams("item-1", env as unknown as Parameters<typeof syncRecurringStreams>[1]);
    expect(stats).toEqual({ upserted: 0, tombstoned: 0 });
    expect(mockCreatePlaidClient).not.toHaveBeenCalled();
    expect(mockRecurringGet).not.toHaveBeenCalled();
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("no-ops when the flag is explicitly 'false'", async () => {
    env.PLAID_RECURRING_ENABLED = "false";
    const stats = await syncRecurringStreams("item-1", env as unknown as Parameters<typeof syncRecurringStreams>[1]);
    expect(stats).toEqual({ upserted: 0, tombstoned: 0 });
    expect(mockRecurringGet).not.toHaveBeenCalled();
  });

  it("proceeds to load the item (and would call Plaid) when the flag is 'true'", async () => {
    env.PLAID_RECURRING_ENABLED = "true";
    // No item row → the function returns after the gate's DB read, proving the
    // gate let execution through. We assert the DB_CORE lookup happened.
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    const stats = await syncRecurringStreams("missing-item", env as unknown as Parameters<typeof syncRecurringStreams>[1]);
    expect(stats).toEqual({ upserted: 0, tombstoned: 0 });
    expect(env.DB_CORE.prepare).toHaveBeenCalled();
  });
});

// ── PRODUCT_NOT_READY ────────────────────────────────────────────────────────
//
// Recurring data is DERIVED from the `transactions` product, so Plaid needs
// 180+ days of history before it emits streams — the initial_link call on a
// fresh Item almost always returns PRODUCT_NOT_READY (observed in prod
// 2026-07-26 on item EjLk3Ov…, 24s after link). It resolves itself when Plaid
// pushes RECURRING_TRANSACTIONS_UPDATE.
//
// Treating it as a hard error meant an ERROR log + Sentry event on every new
// Plus link, and on the WEBHOOK path a throw that re-raises to make the
// Cloudflare Queue retry toward the DLQ on a condition retries cannot fix.
// syncInvestmentHoldings and initialSync already swallow it; these pin the
// third path to the same contract.

describe("syncRecurringStreams — PRODUCT_NOT_READY", () => {
  const itemRow = {
    id: "row-1", user_id: "user-1", item_id: "item-1",
    access_token_encrypted: "enc:v1:fake",
  };

  it("returns empty stats instead of throwing (Plaid hasn't analysed the Item yet)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(itemRow);
    mockRecurringGet.mockRejectedValueOnce({
      response: { data: { error_code: "PRODUCT_NOT_READY" } },
    });

    const stats = await syncRecurringStreams("item-1", env as unknown as Parameters<typeof syncRecurringStreams>[1]);

    // No throw — the RECURRING_TRANSACTIONS webhook re-runs this later.
    expect(stats).toEqual({ upserted: 0, tombstoned: 0 });
    expect(mockRecurringGet).toHaveBeenCalled();
  });

  it("RE-throws a real Plaid failure (a retry CAN fix these)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(itemRow);
    mockRecurringGet.mockRejectedValueOnce({
      response: { data: { error_code: "INVALID_CREDENTIALS" } },
    });

    await expect(
      syncRecurringStreams("item-1", env as unknown as Parameters<typeof syncRecurringStreams>[1]),
    ).rejects.toBeDefined();
  });
});

describe("syncRecurringStreams — Compound Plus gate (2026-07-10)", () => {
  it("no-ops for a base-tier owner even with PLAID_RECURRING_ENABLED='true' (live sync is a Compound Plus feature)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: "row-1", user_id: "user-1", item_id: "item-1",
      access_token_encrypted: "enc:v1:fake",
    });
    mockIsPlusTier.mockResolvedValueOnce(false);
    const stats = await syncRecurringStreams("item-1", env as unknown as Parameters<typeof syncRecurringStreams>[1]);
    expect(stats).toEqual({ upserted: 0, tombstoned: 0 });
    expect(mockIsPlusTier).toHaveBeenCalledWith("user-1", expect.anything());
    expect(mockCreatePlaidClient).not.toHaveBeenCalled();
    expect(mockRecurringGet).not.toHaveBeenCalled();
  });

  it("still syncs (calls Plaid) for a Plus-tier owner", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: "row-1", user_id: "user-1", item_id: "item-1",
      access_token_encrypted: "enc:v1:fake",
    });
    mockIsPlusTier.mockResolvedValueOnce(true);
    mockRecurringGet.mockResolvedValueOnce({
      data: { inflow_streams: [], outflow_streams: [], request_id: "req-1" },
    });
    const stats = await syncRecurringStreams("item-1", env as unknown as Parameters<typeof syncRecurringStreams>[1]);
    expect(stats).toEqual({ upserted: 0, tombstoned: 0 });
    expect(mockIsPlusTier).toHaveBeenCalledWith("user-1", expect.anything());
    expect(mockRecurringGet).toHaveBeenCalledWith({ access_token: "decrypted:enc:v1:fake" });
  });
});
