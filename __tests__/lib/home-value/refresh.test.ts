/**
 * Tests for the monthly home-value refresh sweep (lib/home-value/refresh.ts):
 *   • no-op (enabled:false) when HOME_VALUE_ENABLED is off — never queries
 *   • happy path: scans candidates, estimates, applies, counts updates
 */

// Automatic valuation is Compound Plus-gated. Default to Plus so the
// refresh-behavior tests run the real path; the gate has its own case below.
const mockIsPlusTier = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...a: unknown[]) => mockIsPlusTier(...a),
}));

import { runHomeValueRefresh } from "@/lib/home-value/refresh";
import { __resetHomeValueProviderForTests } from "@/lib/home-value";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";

function fakeEnv(db: ReturnType<typeof mockD1Database>) {
  return {
    DB_CORE: db,
    KV_CACHE: { get: jest.fn(), put: jest.fn(), delete: jest.fn() },
  } as never;
}

beforeEach(() => {
  __resetHomeValueProviderForTests();
  delete process.env.HOME_VALUE_ENABLED;
  process.env.RENTCAST_API_KEY = "rc_test_key";
  mockIsPlusTier.mockReset().mockResolvedValue(true);
});

it("is a no-op and never queries when the integration is disabled", async () => {
  const db = mockD1Database();
  const res = await runHomeValueRefresh(fakeEnv(db));
  expect(res).toMatchObject({ enabled: false, scanned: 0, updated: 0 });
  expect(db._stmt.all).not.toHaveBeenCalled();
});

it("estimates and applies for each auto-sync candidate", async () => {
  process.env.HOME_VALUE_ENABLED = "true";
  const db = mockD1Database();
  // candidates query
  db._stmt.all.mockResolvedValueOnce({ results: [{ id: ACCT, user_id: USER }], success: true, meta: {} });
  // dbGetHomeValueAddress (.first #1), then dbApplyHomeValueRefresh→dbGetHomeValueLink (.first #2)
  db._stmt.first
    .mockResolvedValueOnce({ home_value_address_encrypted: "123 Main St, Austin, TX" })
    .mockResolvedValueOnce({
      id: ACCT,
      home_value_provider: "rentcast",
      home_value_provider_ref: "p1",
      home_value_auto_sync: 1,
      home_value_is_manual_override: 0,
      home_value_last_synced_at: null,
      current_balance_cents: 40_000_000,
    });
  db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

  global.fetch = jest.fn(async () =>
    ({ ok: true, status: 200, json: async () => ({ price: 500000 }), text: async () => "" } as unknown as Response),
  ) as unknown as typeof fetch;

  const res = await runHomeValueRefresh(fakeEnv(db));
  expect(res.enabled).toBe(true);
  expect(res.scanned).toBe(1);
  expect(res.updated).toBe(1);
  expect(res.skippedOverride).toBe(0);
  expect(res.skippedNonPlus).toBe(0);
  expect(res.failed).toBe(0);
});

it("skips a candidate whose owner is no longer Plus (no provider call)", async () => {
  process.env.HOME_VALUE_ENABLED = "true";
  const db = mockD1Database();
  db._stmt.all.mockResolvedValueOnce({ results: [{ id: ACCT, user_id: USER }], success: true, meta: {} });
  mockIsPlusTier.mockResolvedValue(false);
  const fetchSpy = jest.fn();
  global.fetch = fetchSpy as unknown as typeof fetch;

  const res = await runHomeValueRefresh(fakeEnv(db));
  expect(res.scanned).toBe(1);
  expect(res.skippedNonPlus).toBe(1);
  expect(res.updated).toBe(0);
  expect(fetchSpy).not.toHaveBeenCalled();
});
