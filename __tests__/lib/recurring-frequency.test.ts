/**
 * Tests for lib/recurring-overrides.setRecurringFrequency — the function
 * behind the /app/subscriptions dropdown. Two bugs prompted these tests:
 *
 *   (1) Setting a frequency on a previously-excluded merchant didn't flip
 *       kind back to force_include, so the merchant silently disappeared
 *       from the page after "saving."
 *   (2) Picking "Monthly" (which sends null) on a merchant with no override
 *       row created a phantom force_include row, falsely marking the
 *       merchant as a user-confirmed subscription.
 *
 * Also covers the migration-0018 days variant (weekly/biweekly).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

// `mockEnv` keeps the mock typing for setup (DB_CORE._stmt access in
// beforeEach). `env` is the same object cast to CompoundEnv so calling
// setRecurringFrequency typechecks. Casting through unknown because the
// code path here only touches DB_CORE — no R2/IMAGES/ANALYTICS to stub.
const mockEnv = createMockEnv();
const env     = mockEnv as unknown as CompoundEnv;

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/household", () => ({
  getHouseholdKey: jest.fn().mockResolvedValue({ householdId: null }),
}));

import { setRecurringFrequency } from "@/lib/recurring-overrides";

interface Row { id: string; merchant_key: string; kind: string; frequency_months: number | null; frequency_days: number | null }

// In-memory "rows" we mutate via the mocked D1 to assert end-state.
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

  // findOverrideRowIds reads all rows for the scope; we filter to whatever's in `rows`.
  stmt.all.mockImplementation(async () => ({ results: rows.map((r) => ({ id: r.id, merchant_key: r.merchant_key })) }));

  // run() interprets the last SQL: INSERT appends, UPDATE mutates in-place.
  stmt.run.mockImplementation(async () => {
    if (lastSql.startsWith("INSERT INTO recurring_overrides")) {
      // SQL has 6 placeholders: id, user_id, household_id, merchant_key, months, days
      // (kind is a literal 'force_include').
      const [id, , , merchant_key, months, days] = lastBinds as [string, string, string | null, string, number | null, number | null];
      rows.push({ id, merchant_key, kind: "force_include", frequency_months: months, frequency_days: days });
    } else if (lastSql.startsWith("UPDATE recurring_overrides")) {
      const [months, days, merchant_key, ...ids] = lastBinds as [number | null, number | null, string, ...string[]];
      for (const r of rows) {
        if (ids.includes(r.id)) {
          r.frequency_months = months;
          r.frequency_days   = days;
          r.merchant_key     = merchant_key;
          r.kind             = "force_include";
        }
      }
    }
    return { success: true, meta: { changes: 1 } };
  });
});

describe("setRecurringFrequency — bug fixes", () => {
  it("flips kind from 'exclude' to 'force_include' when the user sets a frequency", async () => {
    rows = [{ id: "r1", merchant_key: "NETFLIX", kind: "exclude", frequency_months: null, frequency_days: null }];
    await setRecurringFrequency("user-1", "Netflix", { months: 3 }, env);
    expect(rows[0]!.kind).toBe("force_include");
    expect(rows[0]!.frequency_months).toBe(3);
    expect(rows[0]!.frequency_days).toBeNull();
  });

  it("does NOT create a phantom force_include row when clearing on a merchant with no override", async () => {
    rows = [];
    await setRecurringFrequency("user-1", "Spotify", null, env);
    expect(rows).toHaveLength(0);
  });

  it("creates a force_include row when setting a frequency on a new merchant", async () => {
    rows = [];
    await setRecurringFrequency("user-1", "Costco", { months: 12 }, env);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      merchant_key:     "COSTCO",
      kind:             "force_include",
      frequency_months: 12,
      frequency_days:   null,
    });
  });

  it("writes frequency_days for weekly cadence (mutually exclusive with months)", async () => {
    rows = [];
    await setRecurringFrequency("user-1", "Daycare", { days: 7 }, env);
    expect(rows[0]).toMatchObject({
      frequency_months: null,
      frequency_days:   7,
    });
  });

  it("switching from months to days clears the months column on update", async () => {
    rows = [{ id: "r1", merchant_key: "NETFLIX", kind: "force_include", frequency_months: 3, frequency_days: null }];
    await setRecurringFrequency("user-1", "Netflix", { days: 14 }, env);
    expect(rows[0]).toMatchObject({
      frequency_months: null,
      frequency_days:   14,
    });
  });

  it("clearing on an existing row nulls both frequency columns and keeps kind=force_include", async () => {
    rows = [{ id: "r1", merchant_key: "NETFLIX", kind: "force_include", frequency_months: 3, frequency_days: null }];
    await setRecurringFrequency("user-1", "Netflix", null, env);
    expect(rows[0]).toMatchObject({
      frequency_months: null,
      frequency_days:   null,
      kind:             "force_include",
    });
  });

  it("rejects out-of-range months", async () => {
    await expect(setRecurringFrequency("user-1", "Netflix", { months: 99 }, env))
      .rejects.toThrow(/1 and 36/);
  });

  it("rejects out-of-range days", async () => {
    await expect(setRecurringFrequency("user-1", "Netflix", { days: 0 }, env))
      .rejects.toThrow(/1 and 365/);
  });

  it("returns silently on empty merchant key (after normalization)", async () => {
    await setRecurringFrequency("user-1", "   ", { months: 1 }, env);
    expect(rows).toHaveLength(0);
  });
});
