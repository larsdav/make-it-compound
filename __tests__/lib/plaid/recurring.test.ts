/**
 * Tests for lib/plaid/recurring.ts — the PLAID_RECURRING_ENABLED cost gate.
 *
 * Recurring Transactions bills ~$0.15 per connected account/mo on top of the
 * transactions base, and the recurring product is INITIALIZED the first time
 * /transactions/recurring/get is called. The gate is the single choke point
 * every caller routes through (initial-link queue, RECURRING_* webhook,
 * onboarding workflow, manual /api/plaid/recurring/sync), so this verifies it
 * stops the Plaid call (and therefore the billing + product init) when off.
 *
 * Regression: the flag was documented (spec + migration 0062) but never
 * actually checked — the recurring product was unconditionally ON in prod with
 * no off-switch. This test fails on the old (gate-less) behavior.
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
  decryptPlaidAccessToken: (s: string) => `decrypted:${s}`,
}));
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { syncRecurringStreams } from "@/lib/plaid/recurring";

beforeEach(() => {
  jest.clearAllMocks();
  env.PLAID_RECURRING_ENABLED = "true";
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
