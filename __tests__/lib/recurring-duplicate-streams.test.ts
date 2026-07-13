/**
 * Regression tests for duplicate-stream rows on the subscriptions/bills list
 * (2026-07-13 "YouTube shows up twice — once at the old rate" bug).
 *
 * Re-linking a bank issues a NEW Plaid Item with new stream ids while the
 * merchant (and merchant_entity_id) stays the same. Until cleanup runs
 * (deleteRecurringStreamsForAccounts — which the 2026-07-06 incident
 * predated), a DEAD twin stream and the live stream coexist in
 * recurring_streams, both MATURE + is_active. Two failures compounded:
 *
 *   1. The stream index maps (streamByEntity / streamByName) were
 *      last-write-wins, so which twin the heuristic bill matched — and
 *      therefore which last_amount was overlaid as the display price — was
 *      an arbitrary function of SQL row order. In prod the DEAD twin won,
 *      so the bill showed the stale old rate.
 *   2. The unmatched live twin was then appended as a SECOND row for the
 *      same subscription — the append loop never deduped against rows
 *      already on the list.
 *
 * Fix: index maps prefer the fresher stream (later last_date), and the
 * append loops (bills + income) skip streams already represented by entity
 * id or normalized display name.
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

jest.mock("@/lib/db/ledger", () => ({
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

jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: jest.fn().mockResolvedValue(true),
}));

import { computeAllRecurring, computeRecurringIncome } from "@/lib/recurring";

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
  mockTxns = [];
  mockStreams = [];
});

const ENTITY = "o0wrRkR74n65aED9YNbX5bYgzLk34O0ewL2Ao";

/** The prod ledger shape: one YouTube charge per month, entity-tagged. */
function youtubeTxns(): TxnRow[] {
  return [
    { date: "2026-07-05", amount_cents: 1729 },
    { date: "2026-06-05", amount_cents: 1729 },
    { date: "2026-05-07", amount_cents: 1636 },
    { date: "2026-04-07", amount_cents: 1512 },
    { date: "2026-03-07", amount_cents: 1512 },
    { date: "2026-02-07", amount_cents: 1512 },
    { date: "2026-01-07", amount_cents: 1512 },
  ].map((t) => ({
    ...t,
    name: "YouTube",
    merchant_name: "YouTube",
    merchant_name_normalized: "YouTube",
    merchant_entity_id: ENTITY,
    category_id: null,
  }));
}

function stream(overrides: Partial<StreamRow>): StreamRow {
  return {
    plaid_stream_id: "stream_x",
    stream_type: "outflow",
    merchant_name: "YouTube",
    description: "YouTube",
    status: "MATURE",
    frequency: "MONTHLY",
    average_amount_cents: 2005,
    last_amount_cents: 1729,
    pfc_primary: "ENTERTAINMENT",
    pfc_detailed: "ENTERTAINMENT_TV_AND_MOVIES",
    merchant_entity_id: ENTITY,
    first_date: "2025-01-29",
    last_date: "2026-07-05",
    ...overrides,
  };
}

/** Live stream on the re-linked Item — last charged this month at $17.29. */
const LIVE_TWIN = stream({ plaid_stream_id: "stream_live" });

/** Orphaned twin from the dead Item — same merchant + entity, stopped at the
 *  old $16.36 rate, still MATURE + active because the dead Item never syncs. */
const DEAD_TWIN = stream({
  plaid_stream_id: "stream_dead",
  average_amount_cents: 1553,
  last_amount_cents: 1636,
  first_date: "2026-03-10",
  last_date: "2026-05-08",
});

describe("computeAllRecurring — dead-twin stream dedupe", () => {
  it("renders ONE row at the LIVE stream's amount when a dead twin coexists", async () => {
    mockTxns = youtubeTxns();
    // Dead twin FIRST so plain last-write-wins would pick it for the
    // overlay — the fresher-index rule must pick the live one instead.
    mockStreams = [DEAD_TWIN, LIVE_TWIN];

    const bills = await computeAllRecurring("user-1", env);
    const youtube = bills.filter((b) => b.merchant === "YouTube");

    expect(youtube).toHaveLength(1);
    expect(youtube[0]!.typicalCents).toBe(1729); // live rate, not the dead twin's 1636
    expect(youtube[0]!.stale).toBe(false);
  });

  it("appends only the fresher of two unmatched same-name streams (no heuristic rows)", async () => {
    mockStreams = [DEAD_TWIN, LIVE_TWIN];

    const bills = await computeAllRecurring("user-1", env);
    const youtube = bills.filter((b) => b.merchant === "YouTube");

    expect(youtube).toHaveLength(1);
    expect(youtube[0]!.typicalCents).toBe(1729);
  });

  it("still appends genuinely distinct unmatched streams (different name + entity)", async () => {
    mockStreams = [
      LIVE_TWIN,
      stream({
        plaid_stream_id: "stream_other",
        merchant_name: "Netflix",
        description: "Netflix",
        merchant_entity_id: "ent_netflix",
        last_amount_cents: 1549,
      }),
    ];

    const bills = await computeAllRecurring("user-1", env);

    expect(bills.filter((b) => b.merchant === "YouTube")).toHaveLength(1);
    expect(bills.filter((b) => b.merchant === "Netflix")).toHaveLength(1);
  });
});

describe("computeRecurringIncome — same dedupe on the income variant", () => {
  it("appends only one row for twin payroll streams", async () => {
    mockStreams = [
      stream({
        plaid_stream_id: "stream_pay_dead",
        stream_type: "inflow",
        merchant_name: "",
        description: "ACME PAYROLL",
        merchant_entity_id: "ent_acme",
        frequency: "BIWEEKLY",
        last_amount_cents: 143_320,
        pfc_primary: "INCOME",
        pfc_detailed: "INCOME_SALARY",
        last_date: "2026-06-28",
      }),
      stream({
        plaid_stream_id: "stream_pay_live",
        stream_type: "inflow",
        merchant_name: "",
        description: "ACME PAYROLL",
        merchant_entity_id: "ent_acme",
        frequency: "BIWEEKLY",
        last_amount_cents: 145_000,
        pfc_primary: "INCOME",
        pfc_detailed: "INCOME_SALARY",
        last_date: "2026-07-10",
      }),
    ];

    const income = await computeRecurringIncome("user-1", env);
    const acme = income.filter((i) => i.source === "ACME PAYROLL");

    expect(acme).toHaveLength(1);
    expect(acme[0]!.typicalCents).toBe(145_000); // the fresher stream
  });
});
