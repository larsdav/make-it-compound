/**
 * Regression tests for merchant display-name selection + stream matching
 * (2026-07-13 "CenterPoint shows up twice — as CPS Energy $100.63 and
 * CPENERGY MNGCO MGC $98" bug).
 *
 * Plaid Enrich mislabeled ONE CenterPoint charge (2026-06-09) with the wrong
 * brand ("Cps Energy" — a different utility). Two failures compounded:
 *
 *   1. The bill group's display name was taken from the NEWEST prior-month
 *      row (current-month rows are skipped for aggregation), so the single
 *      mislabeled June row renamed the whole group to "Cps Energy".
 *   2. Plaid-stream matching + append dedup key on the normalized DISPLAY
 *      name. The stream (correctly named "Cpenergy Mngco Mgc") no longer
 *      matched, so instead of overlaying last_amount it APPENDED a second
 *      row — same bill, two rows, two amounts.
 *
 * Fix: display = most frequent raw name across the group's rows (ties →
 * most recent), and stream matching/dedup falls back to the raw-name
 * grouping key (`groupNameKey`) when the display diverges from it.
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

import { computeAllRecurring, computeRecurring } from "@/lib/recurring";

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

/** The prod ledger shape: monthly CenterPoint utility ACH, name-grouped
 *  (no entity id). The June row carries Enrich's WRONG brand name. */
function centerpointTxns(): TxnRow[] {
  return [
    { date: "2026-07-09", normalized: "Cpenergy Mngco Mgc", amount_cents: 9800 },
    { date: "2026-06-09", normalized: "Cps Energy",         amount_cents: 9800 }, // mislabeled
    { date: "2026-05-11", normalized: "Cpenergy Mngco Mgc", amount_cents: 9800 },
    { date: "2026-04-10", normalized: "Cpenergy Mngco Mgc", amount_cents: 9800 },
    { date: "2026-03-12", normalized: "Cpenergy Mngco Mgc", amount_cents: 9800 },
    { date: "2026-02-11", normalized: "Cpenergy Mngco Mgc", amount_cents: 10584 },
    { date: "2026-01-09", normalized: "Cpenergy Mngco Mgc", amount_cents: 10600 },
  ].map(({ date, normalized, amount_cents }) => ({
    date,
    amount_cents,
    name: "CPENERGY MNGCO MGC ACH DR",
    merchant_name: "Cpenergy Mngco Mgc",
    merchant_name_normalized: normalized,
    merchant_entity_id: null,
    category_id: null,
  }));
}

const CENTERPOINT_STREAM: StreamRow = {
  plaid_stream_id: "stream_cp",
  stream_type: "outflow",
  merchant_name: "Cpenergy Mngco Mgc",
  description: "CPENERGY MNGCO MGC ACH DR",
  status: "MATURE",
  frequency: "MONTHLY",
  average_amount_cents: 10085,
  last_amount_cents: 9800,
  pfc_primary: "RENT_AND_UTILITIES",
  pfc_detailed: "RENT_AND_UTILITIES_OTHER_UTILITIES",
  merchant_entity_id: null,
  first_date: "2025-02-10",
  last_date: "2026-07-09",
};

describe("computeAllRecurring — display name survives a single Enrich mislabel", () => {
  it("names the group by the MOST FREQUENT raw name, not the newest row's", async () => {
    mockTxns = centerpointTxns();

    const bills = await computeAllRecurring("user-1", env);
    const cp = bills.filter((b) => /cpenergy|cps/i.test(b.merchant));

    expect(cp).toHaveLength(1);
    expect(cp[0]!.merchant).toBe("Cpenergy Mngco Mgc");
  });

  it("renders ONE row at the stream's last amount (overlay, not a duplicate append)", async () => {
    mockTxns = centerpointTxns();
    mockStreams = [CENTERPOINT_STREAM];

    const bills = await computeAllRecurring("user-1", env);
    const cp = bills.filter((b) => /cpenergy|cps/i.test(b.merchant));

    expect(cp).toHaveLength(1);
    expect(cp[0]!.merchant).toBe("Cpenergy Mngco Mgc");
    expect(cp[0]!.typicalCents).toBe(9800);
    expect(cp[0]!.plaidStatus).toBe("MATURE"); // matched, so controls show a Confirmed badge
  });
});

describe("computeAllRecurring — groupNameKey fallback for brand/raw divergence", () => {
  /** Enrich brands EVERY row ("Microsoft") while Plaid's raw merchant_name —
   *  and the recurring stream's merchant_name — stay raw-side ("MSFT*XBOX").
   *  Most-frequent display can't help here; matching must fall back to the
   *  raw-name grouping key. */
  function xboxTxns(): TxnRow[] {
    return ["2026-06-15", "2026-05-15", "2026-04-15"].map((date) => ({
      date,
      amount_cents: 1699,
      name: "MSFT*XBOX",
      merchant_name: "MSFT*XBOX",
      merchant_name_normalized: "Microsoft",
      merchant_entity_id: null,
      category_id: null,
    }));
  }

  it("overlays the stream via the raw-name group key instead of appending a twin", async () => {
    mockTxns = xboxTxns();
    mockStreams = [{
      ...CENTERPOINT_STREAM,
      plaid_stream_id: "stream_xbox",
      merchant_name: "MSFT*XBOX",
      description: "MSFT*XBOX",
      average_amount_cents: 1699,
      last_amount_cents: 1799, // price went up on the latest charge
      pfc_primary: "ENTERTAINMENT",
      pfc_detailed: "ENTERTAINMENT_TV_AND_MOVIES",
      first_date: "2025-08-15",
      last_date: "2026-06-15",
    }];

    const bills = await computeAllRecurring("user-1", env);
    const xbox = bills.filter((b) => /microsoft|msft/i.test(b.merchant));

    expect(xbox).toHaveLength(1);
    expect(xbox[0]!.merchant).toBe("Microsoft");     // display keeps the brand name
    expect(xbox[0]!.typicalCents).toBe(1799);        // stream last_amount overlaid
    expect(xbox[0]!.plaidStatus).toBe("MATURE");
  });
});

describe("computeRecurring (dashboard upcoming) — same guards", () => {
  it("shows ONE upcoming entry when the newest prior row was mislabeled", async () => {
    // No July charge — the bill is genuinely "upcoming". Newest prior row
    // (June) is the mislabeled one, exactly the prod shape on July 1-8.
    mockTxns = centerpointTxns().filter((t) => t.date !== "2026-07-09");
    mockStreams = [{ ...CENTERPOINT_STREAM, last_date: "2026-06-09" }];

    const upcoming = await computeRecurring("user-1", env);
    const cp = upcoming.filter((u) => /cpenergy|cps/i.test(u.merchant));

    expect(cp).toHaveLength(1);
    expect(cp[0]!.merchant).toBe("Cpenergy Mngco Mgc");
    expect(cp[0]!.typicalCents).toBe(9800); // stream last_amount overlaid
  });
});
