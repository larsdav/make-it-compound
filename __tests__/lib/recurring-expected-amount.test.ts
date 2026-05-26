/**
 * Tests for setRecurringExpectedAmount — migration 0034. The UI on
 * /app/subscriptions calls this via a server action when the user pins
 * an expected charge amount with a tolerance band. Mirrors the
 * setRecurringFrequency behavior tests: setting an amount implies the
 * merchant is a real subscription (kind='force_include'), clearing on a
 * row that doesn't exist is a no-op, and out-of-range values throw.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const mockEnv = createMockEnv();
const env     = mockEnv as unknown as CompoundEnv;

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/household", () => ({
  getHouseholdKey: jest.fn().mockResolvedValue({ householdId: null }),
}));

import { setRecurringExpectedAmount } from "@/lib/recurring-overrides";

interface Row {
  id: string;
  merchant_key: string;
  kind: string;
  expected_amount_cents: number | null;
  amount_tolerance_pct:  number | null;
}

let rows: Row[] = [];
let lastSql = "";
let lastBinds: unknown[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  rows = [];
  lastSql = "";
  lastBinds = [];

  const stmt = mockEnv.DB_CORE._stmt;
  mockEnv.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
  stmt.bind.mockImplementation((...binds: unknown[]) => { lastBinds = binds; return stmt; });

  stmt.all.mockImplementation(async () => ({ results: rows.map((r) => ({ id: r.id, merchant_key: r.merchant_key })) }));

  stmt.run.mockImplementation(async () => {
    if (lastSql.startsWith("INSERT INTO recurring_overrides")) {
      // (id, user_id, household_id, merchant_key, expected_amount_cents, amount_tolerance_pct)
      const [id, , , merchant_key, expected_amount_cents, amount_tolerance_pct] =
        lastBinds as [string, string, string | null, string, number | null, number | null];
      rows.push({ id, merchant_key, kind: "force_include", expected_amount_cents, amount_tolerance_pct });
    } else if (lastSql.startsWith("UPDATE recurring_overrides")) {
      // (expected_amount_cents, amount_tolerance_pct, merchant_key, id)
      const [expected_amount_cents, amount_tolerance_pct, merchant_key, id] =
        lastBinds as [number | null, number | null, string, string];
      for (const r of rows) {
        if (r.id === id) {
          r.expected_amount_cents = expected_amount_cents;
          r.amount_tolerance_pct  = amount_tolerance_pct;
          r.merchant_key          = merchant_key;
          r.kind                  = "force_include";
        }
      }
    }
    return { success: true, meta: { changes: 1 } };
  });
});

describe("setRecurringExpectedAmount", () => {
  it("inserts a force_include row with expected amount + tolerance", async () => {
    await setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: 1599, tolerancePct: 10 }, env);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      merchant_key:          "NETFLIX",
      kind:                  "force_include",
      expected_amount_cents: 1599,
      amount_tolerance_pct:  10,
    });
  });

  it("omitted tolerance is stored as NULL so the lib default applies", async () => {
    await setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: 1599 }, env);
    expect(rows[0]!.amount_tolerance_pct).toBeNull();
  });

  it("flips kind from 'exclude' to 'force_include' when an amount is set", async () => {
    rows = [{ id: "r1", merchant_key: "NETFLIX", kind: "exclude", expected_amount_cents: null, amount_tolerance_pct: null }];
    await setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: 1599 }, env);
    expect(rows[0]!.kind).toBe("force_include");
    expect(rows[0]!.expected_amount_cents).toBe(1599);
  });

  it("clearing on a merchant with no override is a no-op (no phantom row)", async () => {
    await setRecurringExpectedAmount("user-1", "Spotify", null, env);
    expect(rows).toHaveLength(0);
  });

  it("clearing on an existing row nulls both columns and keeps kind=force_include", async () => {
    rows = [{ id: "r1", merchant_key: "NETFLIX", kind: "force_include", expected_amount_cents: 1599, amount_tolerance_pct: 10 }];
    await setRecurringExpectedAmount("user-1", "Netflix", null, env);
    expect(rows[0]).toMatchObject({
      expected_amount_cents: null,
      amount_tolerance_pct:  null,
      kind:                  "force_include",
    });
  });

  it("rejects expected amount of 0 or negative", async () => {
    await expect(setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: 0 }, env))
      .rejects.toThrow(/expected_amount_cents/);
    await expect(setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: -50 }, env))
      .rejects.toThrow(/expected_amount_cents/);
  });

  it("rejects expected amount above the $10k cap", async () => {
    await expect(setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: 1_000_001 }, env))
      .rejects.toThrow(/expected_amount_cents/);
  });

  it("rejects out-of-range tolerance", async () => {
    await expect(setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: 1599, tolerancePct: 0 }, env))
      .rejects.toThrow(/amount_tolerance_pct/);
    await expect(setRecurringExpectedAmount("user-1", "Netflix", { expectedCents: 1599, tolerancePct: 101 }, env))
      .rejects.toThrow(/amount_tolerance_pct/);
  });

  it("returns silently on empty merchant key (after normalization)", async () => {
    await setRecurringExpectedAmount("user-1", "   ", { expectedCents: 1599 }, env);
    expect(rows).toHaveLength(0);
  });
});
