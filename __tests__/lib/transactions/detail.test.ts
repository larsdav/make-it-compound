/**
 * getTransactionDetail (lib/transactions/detail.ts) — the shared read behind
 * the web /app/transactions/[id] page and GET /api/transactions/[id].
 *
 *   1. Missing / out-of-household rows return null (no existence leak)
 *   2. The stored recurring-stream lookup is Plus-gated: base tier NEVER
 *      queries recurring_streams (mirrors the bills read path's tier gate)
 *   3. Heuristic isRecurring badge matches the list's lowercase merchant set
 *   4. Merchant history: present with recent rows when the merchant repeats,
 *      omitted (null) when this is its only transaction
 *   5. History matching prefers the indexed merchant_entity_id over the name
 *   6. Transfer pair maps direction from which leg this row is
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

const mockEnv = createMockEnv();
const env = mockEnv as unknown as CompoundEnv;

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TX     = "11111111-1111-4111-8111-111111111111";
const TX2    = "44444444-4444-4444-8444-444444444444";
const ACCT   = "22222222-2222-4222-8222-222222222222";

const SOLO = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };

const mockScope = jest.fn();
jest.mock("@/lib/household", () => {
  const actual = jest.requireActual("@/lib/household");
  return { ...actual, getHouseholdReadScope: (...a: unknown[]) => mockScope(...a) };
});

const mockCategories = jest.fn();
jest.mock("@/lib/categories-cache", () => ({
  getCategoriesForScope: (...a: unknown[]) => mockCategories(...a),
}));

const mockBadges = jest.fn();
jest.mock("@/lib/recurring", () => ({
  getRecurringMerchantBadges: (...a: unknown[]) => mockBadges(...a),
}));

const mockTier = jest.fn();
jest.mock("@/lib/billing/tier", () => ({
  resolvePlanTier: (...a: unknown[]) => mockTier(...a),
}));

// Account masks are encrypted at rest — the helper must route them through
// decryptAccountMask (regression: the card rendered raw `enc:v1:…` on dev,
// 2026-07-15). Identity-with-marker so the assertion can see the call.
const mockDecryptMask = jest.fn((v: string) => `dec(${v})`);
jest.mock("@/lib/encryption", () => ({
  decryptAccountMask: (v: string) => mockDecryptMask(v),
}));

import { getTransactionDetail } from "@/lib/transactions/detail";

/** Base transactions row the ledger returns for the main SELECT. */
function baseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TX,
    user_id: USER_A,
    date: "2026-07-01",
    merchant_name: "Starbucks",
    merchant_name_normalized: "Starbucks",
    name: "STARBUCKS #1234 SEATTLE",
    amount_cents: 615,
    category_id: null,
    category_source: "ai",
    ai_confidence: "high",
    account_id: ACCT,
    notes: null,
    pending: 0,
    merchant_logo_url: null,
    merchant_entity_id: null,
    created_at: "2026-07-01T12:00:00.000Z",
    excluded_from_rate: 0,
    is_manual: 0,
    ...overrides,
  };
}

/** SQL-routed D1 mock: each prepare() returns a fresh statement whose
 *  first()/all() answer from the routing table, so the helper's concurrent
 *  Promise.all fan-out can't cross wires. Captures every (sql, bindings). */
type Routed = { first?: (sql: string, binds: unknown[]) => unknown; all?: (sql: string, binds: unknown[]) => unknown[] };
const seen: { sql: string; bindings: unknown[] }[] = [];

function routeDb(db: { prepare: jest.Mock }, route: Routed) {
  db.prepare.mockImplementation((sql: string) => {
    const make = (bindings: unknown[]) => ({
      bind: (...args: unknown[]) => make(args),
      first: async () => {
        seen.push({ sql, bindings });
        return route.first ? route.first(sql, bindings) : null;
      },
      all: async () => {
        seen.push({ sql, bindings });
        return { results: route.all ? route.all(sql, bindings) : [] };
      },
    });
    return make([]);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  seen.length = 0;
  mockScope.mockResolvedValue(SOLO);
  mockCategories.mockResolvedValue([]);
  mockBadges.mockResolvedValue([]);
  mockTier.mockResolvedValue("base");
  routeDb(mockEnv.DB_CORE, {
    first: (sql) =>
      sql.includes("FROM accounts")
        ? { id: ACCT, name: "Checking", mask: "1234", institution_name: "Chase" }
        : null,
    all: () => [],
  });
});

describe("getTransactionDetail", () => {
  it("returns null when the row is missing (no existence leak)", async () => {
    routeDb(mockEnv.DB_LEDGER, { first: () => null });
    expect(await getTransactionDetail(env, USER_A, TX)).toBeNull();
  });

  it("base tier: never queries recurring_streams; heuristic badge still set", async () => {
    mockBadges.mockResolvedValue(["starbucks"]);
    routeDb(mockEnv.DB_LEDGER, {
      first: (sql) => (sql.includes("FROM transactions") && sql.includes("LIMIT 1") ? baseRow() : null),
      all: () => [],
    });
    const d = await getTransactionDetail(env, USER_A, TX);
    expect(d).not.toBeNull();
    expect(d!.isRecurring).toBe(true);
    expect(d!.recurringStream).toBeNull();
    expect(seen.some((c) => c.sql.includes("recurring_streams"))).toBe(false);
    // Mask is decrypted, never the raw stored value (enc:v1:… regression).
    expect(d!.account).toEqual({ id: ACCT, name: "Checking", mask: "dec(1234)", institutionName: "Chase" });
    expect(mockDecryptMask).toHaveBeenCalledWith("1234");
  });

  it("plus tier: surfaces the stored stream", async () => {
    mockTier.mockResolvedValue("plus");
    routeDb(mockEnv.DB_LEDGER, {
      first: (sql) => {
        if (sql.includes("FROM transactions") && sql.includes("LIMIT 1")) return baseRow();
        if (sql.includes("FROM recurring_streams"))
          return {
            frequency: "MONTHLY", average_amount_cents: 615, last_amount_cents: 615,
            next_date: "2026-08-01", last_date: "2026-07-01", status: "MATURE", stream_type: "outflow",
          };
        return null;
      },
      all: () => [],
    });
    const d = await getTransactionDetail(env, USER_A, TX);
    expect(d!.recurringStream).toEqual({
      frequency: "MONTHLY", averageAmountCents: 615, lastAmountCents: 615,
      nextDate: "2026-08-01", lastDate: "2026-07-01", status: "MATURE", streamType: "outflow",
    });
  });

  it("merchant history: present when the merchant repeats, with recent rows", async () => {
    routeDb(mockEnv.DB_LEDGER, {
      first: (sql) => {
        if (sql.includes("FROM transactions") && sql.includes("LIMIT 1")) return baseRow();
        if (sql.includes("COUNT(*)")) return { cnt: 4, spend: 2460, first_date: "2026-01-05" };
        return null;
      },
      all: (sql) => {
        if (sql.includes("ORDER BY date DESC")) {
          return [{ id: TX2, date: "2026-06-20", amount_cents: 615, pending: 0 }];
        }
        if (sql.includes("GROUP BY")) {
          return [
            { month: "2026-01", spend: 615 },
            { month: "2026-06", spend: 1845 },
          ];
        }
        return [];
      },
    });
    const d = await getTransactionDetail(env, USER_A, TX);
    expect(d!.merchantHistory).toEqual({
      merchantLabel: "Starbucks", windowMonths: 12, count: 4, spendCents: 2460,
      firstDate: "2026-01-05",
      monthly: [
        { month: "2026-01", spendCents: 615 },
        { month: "2026-06", spendCents: 1845 },
      ],
      recent: [{ id: TX2, date: "2026-06-20", amountCents: 615, pending: false }],
    });
    // The recent query must exclude the transaction itself.
    const recentCall = seen.find((c) => c.sql.includes("ORDER BY date DESC"));
    expect(recentCall!.bindings).toContain(TX);
  });

  it("merchant history: omitted when this is the merchant's only transaction", async () => {
    routeDb(mockEnv.DB_LEDGER, {
      first: (sql) => {
        if (sql.includes("FROM transactions") && sql.includes("LIMIT 1")) return baseRow();
        if (sql.includes("COUNT(*)")) return { cnt: 1, spend: 615, first_date: "2026-07-01" };
        return null;
      },
      all: () => [],
    });
    const d = await getTransactionDetail(env, USER_A, TX);
    expect(d!.merchantHistory).toBeNull();
  });

  it("history match prefers the indexed merchant_entity_id when present", async () => {
    routeDb(mockEnv.DB_LEDGER, {
      first: (sql) => {
        if (sql.includes("FROM transactions") && sql.includes("LIMIT 1"))
          return baseRow({ merchant_entity_id: "ent_123" });
        if (sql.includes("COUNT(*)")) return { cnt: 2, spend: 1230, first_date: "2026-06-01" };
        return null;
      },
      all: () => [],
    });
    await getTransactionDetail(env, USER_A, TX);
    const agg = seen.find((c) => c.sql.includes("COUNT(*)"));
    expect(agg!.sql).toContain("merchant_entity_id = ?");
    expect(agg!.bindings).toContain("ent_123");
  });

  it("transfer pair: direction reflects which leg this row is", async () => {
    routeDb(mockEnv.DB_LEDGER, {
      first: (sql) => {
        if (sql.includes("FROM transactions")) return baseRow();
        if (sql.includes("FROM transfer_pairs"))
          return { id: "pair-1", outflow_txn_id: TX, inflow_txn_id: TX2, status: "confirmed" };
        return null;
      },
      all: () => [],
    });
    const d = await getTransactionDetail(env, USER_A, TX);
    expect(d!.transferPair).toMatchObject({ id: "pair-1", status: "confirmed", direction: "out" });
  });
});
