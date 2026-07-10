/**
 * Tests for lib/recurring.ts — the Compound Plus tier gate on the Plaid
 * stream MERGE (read side), added 2026-07-10 alongside the sync-side gate in
 * lib/plaid/recurring.ts.
 *
 * Bank-powered recurring/bill-stream detection (exact next-charge dates,
 * "looks cancelled" signals) is now a Compound Plus feature. The SYNC never
 * runs for a base-tier owner (lib/plaid/recurring.ts syncRecurringStreams),
 * but a user who synced streams WHILE on Plus and then downgraded still has
 * live `recurring_streams` rows — this file covers the READ-side gate
 * (loadPlaidStreams, private to lib/recurring.ts) that stops those stale rows
 * from being merged into a base-tier user's results, across all three
 * consumers: computeRecurring (dashboard upcoming), computeAllRecurring
 * (bills/forecast), and computeRecurringIncome.
 *
 * Also covers the fail-open contract: an unexpected tier-lookup error must
 * NOT hide the merge (feature availability over strictness) — the opposite
 * direction from the billable sync-side gate, which fails closed.
 *
 * Fixture design: heuristic history is left EMPTY in every test, so a
 * "stream-only" merchant/income-source can only appear in the result via the
 * Plaid stream merge — a clean signal for whether the gate let it through.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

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
// referenced from them.
let mockStreams: StreamRow[] = [];

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: () => ({
    prepare: (sql: string) => {
      const stmt = {
        bind: () => stmt,
        first: async () => null,
        all: async () =>
          sql.includes("FROM recurring_streams") ? { results: mockStreams } : { results: [] },
      };
      return stmt;
    },
  }),
}));

jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: jest.fn().mockResolvedValue({}),
  householdScopeSql: () => ({ whereClause: "user_id = ?", binds: ["user-1"] }),
  getHouseholdKey: jest.fn().mockResolvedValue({ householdId: null }),
}));

jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds: jest.fn().mockResolvedValue([]),
  transferExclusionClause: () => ({ sql: "", binds: [] }),
  cashflowExclusionClauseForUsers: jest.fn().mockResolvedValue({ sql: "", binds: [] }),
}));

jest.mock("@/lib/recurring-overrides", () => ({
  ...jest.requireActual("@/lib/recurring-overrides"),
  getRecurringOverridesForUser: jest.fn(async () => ({
    excludeSet: new Set<string>(),
    forceIncludeSet: new Set<string>(),
    frequencyByMerchant: new Map<string, number>(),
    frequencyDaysByMerchant: new Map<string, number>(),
    expectedAmountByMerchant: new Map<string, { expectedCents: number; tolerancePct: number }>(),
    staleSnoozedUntilByMerchant: new Map<string, string>(),
  })),
}));

const mockIsPlusTier = jest.fn();
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...a: unknown[]) => mockIsPlusTier(...a),
}));

import { computeRecurring, computeAllRecurring, computeRecurringIncome } from "@/lib/recurring";

const env = createMockEnv() as unknown as CompoundEnv;

// Frozen clock so the fixture's last_date has a known, non-gap-stale gap
// (mirrors recurring-dead-streams.test.ts).
beforeAll(() => {
  jest.useFakeTimers({
    now: new Date("2026-07-09T12:00:00Z"),
    doNotFake: [
      "setTimeout", "setInterval", "setImmediate",
      "clearTimeout", "clearInterval", "clearImmediate",
      "nextTick", "queueMicrotask", "performance",
    ],
  });
});
afterAll(() => jest.useRealTimers());

beforeEach(() => {
  mockStreams = [];
  mockIsPlusTier.mockReset().mockResolvedValue(true);
});

function stream(overrides: Partial<StreamRow>): StreamRow {
  return {
    plaid_stream_id: "stream_x",
    stream_type: "outflow",
    merchant_name: "Netflix",
    description: "NETFLIX.COM",
    status: "MATURE",
    frequency: "MONTHLY",
    average_amount_cents: 1_599,
    last_amount_cents: 1_599,
    pfc_primary: null,
    pfc_detailed: null,
    merchant_entity_id: null,
    first_date: "2024-06-01",
    last_date: "2026-06-25", // ~14 days before the frozen "now" — live, not gap-stale
    ...overrides,
  };
}

/** A stream for a merchant/source the (empty) heuristic never saw — the ONLY
 *  way either can appear in a result is via the Plaid stream merge. */
const STREAM_ONLY_BILL = stream({});
const STREAM_ONLY_INCOME = stream({
  plaid_stream_id:  "stream_income",
  stream_type:      "inflow",
  merchant_name:    "Acme Payroll",
  description:      "ACME PAYROLL",
  pfc_primary:      "INCOME",
  pfc_detailed:     "INCOME_SALARY",
});

describe("computeAllRecurring (bills/forecast) — Plus-tier stream-merge gate", () => {
  it("excludes a stream-only bill for a base-tier user (pure heuristic)", async () => {
    mockStreams = [STREAM_ONLY_BILL];
    mockIsPlusTier.mockResolvedValue(false);

    const bills = await computeAllRecurring("user-1", env);

    expect(bills).toEqual([]);
    expect(mockIsPlusTier).toHaveBeenCalledWith("user-1", expect.anything());
  });

  it("includes a stream-only bill for a Plus-tier user", async () => {
    mockStreams = [STREAM_ONLY_BILL];
    mockIsPlusTier.mockResolvedValue(true);

    const bills = await computeAllRecurring("user-1", env);

    expect(bills.find((b) => b.merchant === "Netflix")).toBeDefined();
  });

  it("fails OPEN (keeps the merge) when the tier lookup throws", async () => {
    mockStreams = [STREAM_ONLY_BILL];
    mockIsPlusTier.mockRejectedValue(new Error("KV unavailable"));

    const bills = await computeAllRecurring("user-1", env);

    expect(bills.find((b) => b.merchant === "Netflix")).toBeDefined();
  });
});

describe("computeRecurring (dashboard upcoming) — Plus-tier stream-merge gate", () => {
  it("excludes a stream-only merchant for a base-tier user", async () => {
    mockStreams = [STREAM_ONLY_BILL];
    mockIsPlusTier.mockResolvedValue(false);

    const upcoming = await computeRecurring("user-1", env);

    expect(upcoming).toEqual([]);
  });

  it("includes a stream-only merchant for a Plus-tier user", async () => {
    mockStreams = [STREAM_ONLY_BILL];
    mockIsPlusTier.mockResolvedValue(true);

    const upcoming = await computeRecurring("user-1", env);

    expect(upcoming.find((u) => u.merchant === "Netflix")).toBeDefined();
  });
});

describe("computeRecurringIncome — Plus-tier stream-merge gate", () => {
  it("excludes a stream-only income source for a base-tier user", async () => {
    mockStreams = [STREAM_ONLY_INCOME];
    mockIsPlusTier.mockResolvedValue(false);

    const income = await computeRecurringIncome("user-1", env);

    expect(income).toEqual([]);
  });

  it("includes a stream-only income source for a Plus-tier user", async () => {
    mockStreams = [STREAM_ONLY_INCOME];
    mockIsPlusTier.mockResolvedValue(true);

    const income = await computeRecurringIncome("user-1", env);

    expect(income.find((i) => i.source === "Acme Payroll")).toBeDefined();
  });
});
