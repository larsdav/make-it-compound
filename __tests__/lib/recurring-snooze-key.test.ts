/**
 * Regression test for the "STILL ACTIVE does nothing" bug on enrich-branded
 * subscriptions (e.g. an annual Microsoft charge).
 *
 * Root cause: computeAllRecurring exposed `bill.merchant` from
 * `merchant_name_normalized` (Enrich's brand name, e.g. "Microsoft") but keyed
 * its override lookups (exclude / frequency / expected / stale-snooze) off
 * `normalizeMerchant(merchant_name)` — Plaid's RAW name (e.g.
 * "MICROSOFT*XBOX 0123"). The subscriptions UI writes overrides keyed on the
 * displayed `bill.merchant`, so the snooze landed under one key and the
 * detector looked it up under another → the snooze silently never applied and
 * the "Possibly Cancelled" badge stuck after clicking STILL ACTIVE.
 *
 * Fix: derive the override key from the SAME `raw` string used for `display`
 * (lib/recurring.ts) so the write key and the lookup key always agree.
 *
 * These tests drive computeAllRecurring directly (it's the env-heavy unit that
 * holds the logic) with mocked txns + overrides, no Plaid streams.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { createMockEnv } from "../../__mocks__/cfEnvMock";
import { normalizeMerchant } from "@/lib/merchants/normalize";

interface TxnRow {
  date: string;
  name: string;
  merchant_name: string | null;
  merchant_name_normalized: string | null;
  merchant_entity_id: string | null;
  amount_cents: number;
  category_id: string | null;
}

interface MockOverrides {
  excludeSet: Set<string>;
  forceIncludeSet: Set<string>;
  frequencyByMerchant: Map<string, number>;
  frequencyDaysByMerchant: Map<string, number>;
  expectedAmountByMerchant: Map<string, { expectedCents: number; tolerancePct: number }>;
  staleSnoozedUntilByMerchant: Map<string, string>;
}

interface StreamRow {
  plaid_stream_id: string;
  stream_type: string;
  merchant_name: string | null;
  description: string;
  status: string;
  frequency: string;
  average_amount_cents: number;
  last_amount_cents: number;
  pfc_primary: string | null;
  pfc_detailed: string | null;
  merchant_entity_id: string | null;
  first_date: string | null;
  last_date: string | null;
}

// jest.mock factories are hoisted; only `mock`-prefixed outer vars may be
// referenced from them. These are reassigned per-test in beforeEach.
let mockTxns: TxnRow[] = [];
let mockStreams: StreamRow[] = [];
let mockOverrides: MockOverrides;

jest.mock("@/lib/db/ledger", () => ({
  // Branch on the query: the transactions read returns our fixture rows; the
  // recurring_streams read (loadPlaidStreams) returns the Plaid streams so we
  // can exercise BOTH the heuristic path and the Plaid added-stream path.
  ledgerForUser: () => ({
    prepare: (sql: string) => {
      const stmt = {
        bind: () => stmt,
        first: async () => null,
        all: async () =>
          sql.includes("FROM recurring_streams") ? { results: mockStreams }
          : sql.includes("FROM transactions") ? { results: mockTxns }
          : { results: [] },
      };
      return stmt;
    },
  }),
}));

jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: jest.fn().mockResolvedValue({}),
  householdScopeSql: () => ({ whereClause: "user_id = ?", binds: ["user-1"] }),
}));

jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds: jest.fn().mockResolvedValue([]),
  transferExclusionClause: () => ({ sql: "", binds: [] }),
  cashflowExclusionClauseForUsers: jest.fn().mockResolvedValue({ sql: "", binds: [] }),
}));

jest.mock("@/lib/recurring-overrides", () => ({
  ...jest.requireActual("@/lib/recurring-overrides"),
  getRecurringOverridesForUser: jest.fn(async () => mockOverrides),
}));

// Plaid stream merge is Compound Plus-gated (2026-07-10, see
// recurring-plus-gate.test.ts for the gate itself) — this file is about the
// snooze-keying bug, not the tier gate, so default to Plus so the streams
// fixtures above still merge.
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: jest.fn().mockResolvedValue(true),
}));

import { computeAllRecurring } from "@/lib/recurring";

const env = createMockEnv() as unknown as CompoundEnv;

/** YYYY-MM-15 for N whole months before today (day 15 avoids month overflow). */
function dateMonthsAgo(n: number): string {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n, 15);
  return d.toISOString().slice(0, 10);
}

/** Three charges in months -3/-4/-5 → passes the 3-month threshold, and the
 *  most recent charge (~90 days old) is well past the 45-day monthly-default
 *  stale window, so the merchant is "Possibly Cancelled" unless snoozed. */
function chargesFor(merchantName: string, normalized: string | null): TxnRow[] {
  return [3, 4, 5].map((n) => ({
    date: dateMonthsAgo(n),
    name: merchantName,
    merchant_name: merchantName,
    merchant_name_normalized: normalized,
    merchant_entity_id: "ent_msft",
    amount_cents: 10795,
    category_id: null,
  }));
}

function emptyOverrides(): MockOverrides {
  return {
    excludeSet: new Set(),
    forceIncludeSet: new Set(),
    frequencyByMerchant: new Map(),
    frequencyDaysByMerchant: new Map(),
    expectedAmountByMerchant: new Map(),
    staleSnoozedUntilByMerchant: new Map(),
  };
}

const FUTURE_ISO = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

/** A Plaid recurring stream the heuristic never saw (charges fell outside the
 *  6-month lookback) — exactly the prod "Microsoft" annual case: an
 *  EARLY_DETECTION ANNUALLY stream whose last charge is ~18 months ago, so it
 *  surfaces via the added-stream path and is past the stale window. */
function annualStream(merchantName: string): StreamRow {
  return {
    plaid_stream_id: "stream_1",
    stream_type: "outflow",
    merchant_name: merchantName,
    description: merchantName,
    status: "EARLY_DETECTION",
    frequency: "ANNUALLY",
    average_amount_cents: 10795,
    last_amount_cents: 10795,
    pfc_primary: null,
    pfc_detailed: null,
    merchant_entity_id: null,
    first_date: dateMonthsAgo(20),
    last_date: dateMonthsAgo(20),
  };
}

beforeEach(() => {
  mockTxns = [];
  mockStreams = [];
  mockOverrides = emptyOverrides();
});

describe("computeAllRecurring — stale-snooze override keying", () => {
  it("flags an old-charging merchant as stale by default (control)", async () => {
    mockTxns = chargesFor("MICROSOFT*XBOX 0123", "Microsoft");
    const bills = await computeAllRecurring("user-1", env);
    const ms = bills.find((b) => b.merchant === "Microsoft");
    expect(ms).toBeDefined();
    expect(ms!.stale).toBe(true);
  });

  it("applies the snooze when the Enrich brand name differs from the raw merchant_name (the bug)", async () => {
    // Enrich rewrote a card descriptor ("SQ COFFEE DOWNTOWN") to the recognized
    // brand ("Blue Bottle") — so `display` (= bill.merchant) is "Blue Bottle"
    // but the raw merchant_name is unrelated. The UI writes the snooze keyed on
    // the displayed name; the detector must look it up under the same key, not
    // under the raw merchant_name.
    mockTxns = chargesFor("SQ COFFEE DOWNTOWN", "Blue Bottle");
    mockOverrides.staleSnoozedUntilByMerchant.set(normalizeMerchant("Blue Bottle"), FUTURE_ISO);

    // Sanity: the raw name normalizes to a DIFFERENT key, so this test would
    // fail under the old (raw-keyed) behavior.
    expect(normalizeMerchant("Blue Bottle")).not.toBe(normalizeMerchant("SQ COFFEE DOWNTOWN"));

    const bills = await computeAllRecurring("user-1", env);
    const ms = bills.find((b) => b.merchant === "Blue Bottle");
    expect(ms).toBeDefined();
    expect(ms!.stale).toBe(false);
  });

  it("still applies the snooze for a plain merchant (no Enrich brand divergence)", async () => {
    mockTxns = chargesFor("Spotify", null);
    mockOverrides.staleSnoozedUntilByMerchant.set(normalizeMerchant("Spotify"), FUTURE_ISO);
    const bills = await computeAllRecurring("user-1", env);
    const sp = bills.find((b) => b.merchant === "Spotify");
    expect(sp).toBeDefined();
    expect(sp!.stale).toBe(false);
  });
});

describe("computeAllRecurring — Plaid added-stream snooze (the prod Microsoft bug)", () => {
  // The heuristic never detects this merchant (no in-window transactions); it
  // surfaces only via the Plaid recurring-stream "added" path. Before the fix
  // that path computed `stale` without consulting the snooze, so STILL ACTIVE
  // had no effect on a Plaid-detected annual sub.

  it("flags a long-dormant annual Plaid stream as stale by default (control)", async () => {
    mockStreams = [annualStream("Microsoft")];
    const bills = await computeAllRecurring("user-1", env);
    const ms = bills.find((b) => b.merchant === "Microsoft");
    expect(ms).toBeDefined();
    expect(ms!.stale).toBe(true);
  });

  it("honors STILL ACTIVE (snooze) for a Plaid-added stale stream", async () => {
    mockStreams = [annualStream("Microsoft")];
    mockOverrides.staleSnoozedUntilByMerchant.set(normalizeMerchant("Microsoft"), FUTURE_ISO);
    const bills = await computeAllRecurring("user-1", env);
    const ms = bills.find((b) => b.merchant === "Microsoft");
    expect(ms).toBeDefined();
    expect(ms!.stale).toBe(false);
  });
});
