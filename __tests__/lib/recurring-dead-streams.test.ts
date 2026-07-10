/**
 * Regression tests for the dead-Plaid-stream money-math bug (2026-07-09
 * "$23,792 over your safe-to-spend" incident).
 *
 * Plaid's stream `status` is detection CONFIDENCE — a finished stream (loan
 * paid off, subscription ended) stays MATURE forever with `is_active: false`.
 * The dashboard "upcoming" enrichment appended every MATURE outflow stream not
 * charged this month at its LAST amount, so a $20,756.42 Capital One loan
 * PAYOFF from 13 months earlier counted as an upcoming bill in Safe-to-Spend
 * every single day. The recurring-income variant had the same hole for dead
 * payroll streams (inflated expected income).
 *
 * Two layers of defense, both covered here:
 *   1. loadPlaidStreams filters `is_active = 0` rows in SQL (asserted on the
 *      captured query — the mock D1 can't evaluate SQL).
 *   2. isStreamGapStale skips streams whose last charge is older than 1.5×
 *      their cadence from the dashboard-upcoming and income append/overlay
 *      paths (behavioral — covers streams Plaid hasn't flagged yet and rows
 *      whose payload predates the is_active column).
 *
 * The bills/forecast variant (computeAllRecurring) deliberately KEEPS
 * gap-stale streams and marks them `stale: true` for the subscriptions-page
 * review surface — covered by recurring-snooze-key.test.ts.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

interface TxnRow {
  date: string;
  name: string;
  merchant_name: string | null;
  merchant_name_normalized: string | null;
  merchant_entity_id: string | null;
  amount_cents: number;
  category_id: string | null;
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
// referenced from them.
let mockTxns: TxnRow[] = [];
let mockStreams: StreamRow[] = [];
const mockLedgerSqls: string[] = [];

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: () => ({
    prepare: (sql: string) => {
      mockLedgerSqls.push(sql);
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

// Plaid stream merge is Compound Plus-gated (2026-07-10, see
// recurring-plus-gate.test.ts for the gate itself) — this file is about the
// dead-stream money-math bug, not the tier gate, so default to Plus so the
// stream fixtures above still merge.
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: jest.fn().mockResolvedValue(true),
}));

import { computeRecurring, computeRecurringIncome } from "@/lib/recurring";

const env = createMockEnv() as unknown as CompoundEnv;

// Frozen clock so every fixture date is a literal with a known gap. 2026-07-09
// mirrors the incident day; only Date is faked (async plumbing untouched).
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
  mockTxns = [];
  mockStreams = [];
  mockLedgerSqls.length = 0;
});

/** Stable prior-month charges (June + May 2026) → passes the dashboard
 *  heuristic's "2 of last 3 prior months," not seen in July. */
function heuristicCharges(): TxnRow[] {
  return ["2026-06-15", "2026-05-15"].map((date) => ({
    date,
    name: "Acme Water Utility",
    merchant_name: "Acme Water Utility",
    merchant_name_normalized: null,
    merchant_entity_id: null,
    amount_cents: 9_500,
    category_id: null,
  }));
}

function stream(overrides: Partial<StreamRow>): StreamRow {
  return {
    plaid_stream_id: "stream_x",
    stream_type: "outflow",
    merchant_name: "Merchant",
    description: "MERCHANT",
    status: "MATURE",
    frequency: "MONTHLY",
    average_amount_cents: 10_000,
    last_amount_cents: 10_000,
    pfc_primary: null,
    pfc_detailed: null,
    merchant_entity_id: null,
    first_date: "2024-06-01",
    last_date: "2026-06-25",
    ...overrides,
  };
}

/** The prod Capital One shape: monthly loan stream, still MATURE, last charge
 *  (the payoff — the whole remaining balance) 13 months before today. */
const DEAD_LOAN_PAYOFF = stream({
  plaid_stream_id: "stream_dead_loan",
  merchant_name: "",
  description: "CAPITAL ONE AUTO",
  frequency: "MONTHLY",
  average_amount_cents: 70_003,
  last_amount_cents: 2_075_642,
  pfc_primary: "LOAN_PAYMENTS",
  pfc_detailed: "LOAN_PAYMENTS_PERSONAL_LOAN_PAYMENT",
  last_date: "2025-06-25",
});

/** A live monthly bill: last charged 14 days ago (prior month, under the
 *  45-day monthly stale window). */
const LIVE_BILL = stream({
  plaid_stream_id: "stream_live_bill",
  merchant_name: "T-Mobile",
  description: "T-Mobile",
  frequency: "MONTHLY",
  average_amount_cents: 16_067,
  last_amount_cents: 18_023,
  pfc_primary: "RENT_AND_UTILITIES",
  last_date: "2026-06-25",
});

describe("computeRecurring — dashboard upcoming list (feeds Safe-to-Spend)", () => {
  it("appends a live MATURE stream but SKIPS a gap-stale one (the $20,756 payoff)", async () => {
    mockStreams = [DEAD_LOAN_PAYOFF, LIVE_BILL];

    const upcoming = await computeRecurring("user-1", env);

    expect(upcoming.find((u) => u.merchant === "T-Mobile")?.typicalCents).toBe(18_023);
    expect(upcoming.find((u) => u.merchant === "CAPITAL ONE AUTO")).toBeUndefined();
    // The incident invariant: no phantom four-digit-dollar bill in the list.
    expect(upcoming.every((u) => u.typicalCents < 1_000_000)).toBe(true);
  });

  it("keeps the heuristic average instead of overlaying a gap-stale stream's last_amount", async () => {
    mockTxns = heuristicCharges();
    // Same merchant as the heuristic rows, but the stream died 13 months ago
    // with an outlier final amount (charge moved to another card).
    mockStreams = [stream({
      plaid_stream_id: "stream_stale_overlay",
      merchant_name: "Acme Water Utility",
      description: "ACME WATER UTILITY",
      last_amount_cents: 555_555,
      last_date: "2025-06-25",
    })];

    const upcoming = await computeRecurring("user-1", env);
    const acme = upcoming.find((u) => u.merchant === "Acme Water Utility");

    expect(acme).toBeDefined();
    expect(acme!.typicalCents).toBe(9_500); // heuristic average, not 555_555
  });

  it("loadPlaidStreams excludes rows Plaid flagged is_active = 0 (SQL-level)", async () => {
    mockStreams = [LIVE_BILL];
    await computeRecurring("user-1", env);

    const streamSql = mockLedgerSqls.find((s) => s.includes("FROM recurring_streams"));
    expect(streamSql).toBeDefined();
    expect(streamSql).toContain("is_active IS NULL OR is_active != 0");
    expect(streamSql).toContain("status != 'TOMBSTONED'");
  });
});

describe("computeRecurringIncome — expected-income list", () => {
  it("appends a live payroll stream but SKIPS a dead one (old employer)", async () => {
    mockStreams = [
      stream({
        plaid_stream_id: "stream_dead_payroll",
        stream_type: "inflow",
        merchant_name: "",
        description: "OLD EMPLOYER PAYROLL",
        frequency: "BIWEEKLY",
        last_amount_cents: 250_000,
        pfc_primary: "INCOME",
        pfc_detailed: "INCOME_SALARY",
        last_date: "2025-11-10",
      }),
      stream({
        plaid_stream_id: "stream_live_payroll",
        stream_type: "inflow",
        merchant_name: "",
        description: "CURRENT EMPLOYER PAYROLL",
        frequency: "BIWEEKLY",
        last_amount_cents: 143_320,
        pfc_primary: "INCOME",
        pfc_detailed: "INCOME_SALARY",
        last_date: "2026-06-28", // 11 days ago — inside the 21-day biweekly window
      }),
    ];

    const income = await computeRecurringIncome("user-1", env);

    expect(income.find((i) => i.source === "CURRENT EMPLOYER PAYROLL")?.typicalCents).toBe(143_320);
    expect(income.find((i) => i.source === "OLD EMPLOYER PAYROLL")).toBeUndefined();
  });
});
