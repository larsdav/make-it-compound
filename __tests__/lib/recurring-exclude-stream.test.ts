/**
 * Regression tests for the "Not a Sub does nothing on stream-backed rows"
 * bug (2026-07-13).
 *
 * Clicking "Not a Sub" on /app/subscriptions writes an `exclude` override,
 * and the heuristic path honors it — but enrichBillsWithPlaidStreams'
 * "add streams the heuristic missed" loop never consulted the excludeSet.
 * An excluded merchant never enters the heuristic bill list, so its Plaid
 * stream arrived at the merge unmatched and was appended right back —
 * every compute, forever. The exclusion appeared to save (row in
 * recurring_overrides) but the row never left the page.
 *
 * Acute for streams whose PFC is not TRANSFER_* — the prod trigger was a
 * credit-card payment stream (description "CHASE CREDIT CRD EPAY",
 * pfc LOAN_PAYMENTS / LOAN_PAYMENTS_CREDIT_CARD_PAYMENT) that slipped past
 * the isTransferStream guard, showed up as a "subscription," and could not
 * be dismissed. The income variant had the same hole.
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
let mockExcludeSet = new Set<string>();

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: () => ({
    prepare: (sql: string) => {
      const stmt = {
        bind: () => stmt,
        first: async () => null,
        all: async () =>
          sql.includes("FROM recurring_streams") ? { results: mockStreams }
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
    excludeSet: mockExcludeSet,
    forceIncludeSet: new Set<string>(),
    frequencyByMerchant: new Map<string, number>(),
    frequencyDaysByMerchant: new Map<string, number>(),
    expectedAmountByMerchant: new Map<string, { expectedCents: number; tolerancePct: number }>(),
    staleSnoozedUntilByMerchant: new Map<string, string>(),
  })),
}));

// Stream merge is Plus-gated (see recurring-plus-gate.test.ts) — default to
// Plus so the fixtures merge and the exclude guard is what's under test.
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: jest.fn().mockResolvedValue(true),
}));

import { computeAllRecurring, computeRecurring, computeRecurringIncome } from "@/lib/recurring";

const env = createMockEnv() as unknown as CompoundEnv;

beforeAll(() => {
  jest.useFakeTimers({
    now: new Date("2026-07-13T12:00:00Z"),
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
  mockExcludeSet = new Set<string>();
});

/** The prod trigger shape: a credit-card payment stream Plaid classifies as
 *  LOAN_PAYMENTS (not TRANSFER_OUT), empty merchant_name so the display name
 *  falls back to the description. Live and MATURE. */
const CC_PAYMENT_STREAM: StreamRow = {
  plaid_stream_id: "stream_cc_epay",
  stream_type: "outflow",
  merchant_name: "",
  description: "CHASE CREDIT CRD EPAY",
  status: "MATURE",
  frequency: "MONTHLY",
  average_amount_cents: 75_000,
  last_amount_cents: 75_000,
  pfc_primary: "LOAN_PAYMENTS",
  pfc_detailed: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
  merchant_entity_id: null,
  first_date: "2025-01-03",
  last_date: "2026-07-03",
};

describe("enrichBillsWithPlaidStreams — user exclusion beats the stream merge", () => {
  it("appends an unmatched MATURE stream when NOT excluded (baseline)", async () => {
    mockStreams = [CC_PAYMENT_STREAM];

    const bills = await computeAllRecurring("user-1", env);

    expect(bills.find((b) => b.merchant === "CHASE CREDIT CRD EPAY")).toBeDefined();
  });

  it("does NOT re-add a stream the user marked 'Not a Sub'", async () => {
    mockStreams = [CC_PAYMENT_STREAM];
    mockExcludeSet = new Set(["CHASE CREDIT CRD EPAY"]);

    const bills = await computeAllRecurring("user-1", env);

    expect(bills.find((b) => b.merchant === "CHASE CREDIT CRD EPAY")).toBeUndefined();
  });

  it("dashboard upcoming list also honors the exclusion (pre-existing guard)", async () => {
    mockStreams = [CC_PAYMENT_STREAM];
    mockExcludeSet = new Set(["CHASE CREDIT CRD EPAY"]);

    const upcoming = await computeRecurring("user-1", env);

    expect(upcoming.find((u) => u.merchant === "CHASE CREDIT CRD EPAY")).toBeUndefined();
  });
});

describe("enrichIncomeWithPlaidStreams — same guard on the income variant", () => {
  const INFLOW_STREAM: StreamRow = {
    ...CC_PAYMENT_STREAM,
    plaid_stream_id: "stream_inflow_x",
    stream_type: "inflow",
    merchant_name: "",
    description: "SIDE GIG DEPOSIT",
    pfc_primary: "INCOME",
    pfc_detailed: "INCOME_OTHER_INCOME",
    last_date: "2026-07-06",
  };

  it("appends an unmatched inflow stream when NOT excluded (baseline)", async () => {
    mockStreams = [INFLOW_STREAM];

    const income = await computeRecurringIncome("user-1", env);

    expect(income.find((i) => i.source === "SIDE GIG DEPOSIT")).toBeDefined();
  });

  it("does NOT re-add an excluded inflow stream", async () => {
    mockStreams = [INFLOW_STREAM];
    mockExcludeSet = new Set(["SIDE GIG DEPOSIT"]);

    const income = await computeRecurringIncome("user-1", env);

    expect(income.find((i) => i.source === "SIDE GIG DEPOSIT")).toBeUndefined();
  });
});
