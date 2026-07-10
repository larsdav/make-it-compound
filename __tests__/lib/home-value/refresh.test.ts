/**
 * Tests for the monthly home-value refresh sweep (lib/home-value/refresh.ts):
 *   • no-op (enabled:false) when HOME_VALUE_ENABLED is off — never queries
 *   • happy path: scans candidates, estimates, applies, counts updates
 *   • starvation guard (audit 2026-07-01 WORK-4): every attempted row that
 *     does NOT take the successful-write path (failure, manual override,
 *     non-Plus skip) gets its home_value_last_synced_at stamped so it moves
 *     to the back of the ORDER BY queue instead of consuming the LIMIT batch
 *     forever. Successful writes are stamped by the apply itself.
 */

// Automatic valuation is Compound Plus-gated. Default to Plus so the
// refresh-behavior tests run the real path; the gate has its own case below.
const mockIsPlusTier = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...a: unknown[]) => mockIsPlusTier(...a),
}));

import { runHomeValueRefresh } from "@/lib/home-value/refresh";
import { __resetHomeValueProviderForTests } from "@/lib/home-value";
import { estimateByAddressCached } from "@/lib/home-value/cached-estimate";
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

/** True if the sweep issued the attempt-stamp UPDATE (distinct from the
 *  success path's `home_value_last_synced_at = ?` inside the apply). */
function attemptStamped(db: ReturnType<typeof mockD1Database>): boolean {
  return db.prepare.mock.calls.some(([sql]) =>
    String(sql).includes("home_value_last_synced_at = strftime"),
  );
}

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
  // The successful non-override write already advanced the sync stamp inside
  // dbApplyHomeValueRefresh — no extra attempt-stamp UPDATE.
  expect(attemptStamped(db)).toBe(false);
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
  // Skipped-but-attempted → stamped so it stops sorting first every month.
  expect(attemptStamped(db)).toBe(true);
});

it("stamps a failing row so it moves to the back of the queue", async () => {
  process.env.HOME_VALUE_ENABLED = "true";
  // Single attempt — keeps the provider's real-timer retry backoff out of the test.
  const prevRetry = process.env.HOME_VALUE_RETRY_MAX;
  process.env.HOME_VALUE_RETRY_MAX = "1";
  try {
    const db = mockD1Database();
    db._stmt.all.mockResolvedValueOnce({ results: [{ id: ACCT, user_id: USER }], success: true, meta: {} });
    // Address resolves, then the provider call blows up (network error).
    db._stmt.first.mockResolvedValueOnce({ home_value_address_encrypted: "123 Main St, Austin, TX" });
    global.fetch = jest.fn(async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch;

    const res = await runHomeValueRefresh(fakeEnv(db));
    expect(res.scanned).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.updated).toBe(0);
    expect(attemptStamped(db)).toBe(true);
  } finally {
    if (prevRetry === undefined) delete process.env.HOME_VALUE_RETRY_MAX;
    else process.env.HOME_VALUE_RETRY_MAX = prevRetry;
  }
});

it("stamps a manual-override row (estimate recorded, balance untouched)", async () => {
  process.env.HOME_VALUE_ENABLED = "true";
  const db = mockD1Database();
  db._stmt.all.mockResolvedValueOnce({ results: [{ id: ACCT, user_id: USER }], success: true, meta: {} });
  db._stmt.first
    .mockResolvedValueOnce({ home_value_address_encrypted: "123 Main St, Austin, TX" })
    .mockResolvedValueOnce({
      id: ACCT,
      home_value_provider: "rentcast",
      home_value_provider_ref: "p1",
      home_value_auto_sync: 1,
      home_value_is_manual_override: 1, // user pinned a manual value
      home_value_last_synced_at: null,
      current_balance_cents: 40_000_000,
    });
  db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  global.fetch = jest.fn(async () =>
    ({ ok: true, status: 200, json: async () => ({ price: 500000 }), text: async () => "" } as unknown as Response),
  ) as unknown as typeof fetch;

  const res = await runHomeValueRefresh(fakeEnv(db));
  expect(res.scanned).toBe(1);
  expect(res.skippedOverride).toBe(1);
  expect(res.updated).toBe(0);
  expect(attemptStamped(db)).toBe(true);
});

// 2026-07-10 cost audit: previewHomeValue/addHomeWithValue/linkHomeValue (and
// their REST mirrors) now dedupe repeat estimate lookups through
// estimateByAddressCached (lib/home-value/cached-estimate.ts). The monthly
// sweep deliberately does NOT share that cache — it exists to get a FRESH
// value every cycle. Proven here by pre-warming the cache for the exact
// address the sweep will look up, then confirming the sweep still calls the
// provider directly instead of serving the (hot) cached entry.
it("does NOT use the preview→commit estimate cache — always calls the provider directly", async () => {
  process.env.HOME_VALUE_ENABLED = "true";
  const db = mockD1Database();
  db._stmt.all.mockResolvedValueOnce({ results: [{ id: ACCT, user_id: USER }], success: true, meta: {} });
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

  // A real (Map-backed) KV so a pre-warmed cache entry is genuinely a hit —
  // unlike fakeEnv()'s bare jest.fn() KV, which only the cron itself touches.
  const store = new Map<string, string>();
  const kv = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    put: jest.fn(async (k: string, v: string) => { store.set(k, v); }),
    delete: jest.fn(),
  };
  const env = { DB_CORE: db, KV_CACHE: kv } as never;

  const fetchSpy = jest.fn(async () =>
    ({ ok: true, status: 200, json: async () => ({ price: 500000 }), text: async () => "" } as unknown as Response),
  );
  global.fetch = fetchSpy as unknown as typeof fetch;

  // Pre-warm: exactly the cache a preview/add/link call would have left
  // behind for this same address moments earlier.
  await estimateByAddressCached(env, { line1: "123 Main St, Austin, TX" });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(store.size).toBe(1); // confirms the entry really is cached, not a no-op

  fetchSpy.mockClear();
  const res = await runHomeValueRefresh(env);
  expect(res.updated).toBe(1);
  // If the sweep went through the cache it would have served the pre-warmed
  // entry and never touched fetch again — it must not.
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});
