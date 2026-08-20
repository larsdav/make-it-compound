/**
 * PYF savings-transfer detection — lib/budget-methods/pay-yourself-first/setup.
 *
 * Bug (fixed 2026-08-18): detection matched ONE checking outflow against the
 * FULL target ±5%, inside the first 5 days of the month. That shape assumes a
 * single monthly lump sum out of checking and silently reported `not_detected`
 * for anyone saving any other way. One real household hit all four misses at
 * once — $250 to a brokerage + $250 to savings, every two weeks, one of them a
 * payroll direct-deposit split:
 *
 *   1. no summing (each txn matched against the whole target)
 *   2. first-5-days window (biweekly savers transfer around each payday)
 *   3. checking-outflow only (a direct-deposit split never leaves checking)
 *   4. pre-tax 401k/HSA are not transactions at all
 *
 * These tests pin the replacement: sum across the whole month, from both
 * directions, without double-counting a connected transfer, and report
 * progress rather than a boolean.
 */

const scopeUserIds = ["user-1"];
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: () =>
    Promise.resolve({ userIds: scopeUserIds, isShared: false, ownerId: null, householdId: null }),
  householdScopeSql: () => ({ whereClause: "user_id IN (?)", binds: [...scopeUserIds] }),
}));
jest.mock("@/lib/categories/system", () => ({
  getCashflowExcludedCategoryIdsForUsers: () => Promise.resolve([]),
  budgetSpendExclusionClause: () => ({ sql: "", binds: [] }),
}));

const ledgerRoutes: Array<[string, unknown[]]> = [];
const ledgerDb = {
  prepare: jest.fn((sql: string) => {
    const results = ledgerRoutes.find(([frag]) => sql.includes(frag))?.[1] ?? [];
    const stmt: Record<string, unknown> = {
      bind: jest.fn(() => stmt),
      all: jest.fn().mockResolvedValue({ results, meta: {}, success: true }),
    };
    return stmt;
  }),
};
jest.mock("@/lib/db/ledger", () => ({ ledgerForUser: () => ledgerDb }));

import { detectSavingsTransferForUsers } from "@/lib/budget-methods/pay-yourself-first/setup";

const CHECKING = { id: "acct-checking", user_id: "user-1", type: "depository", subtype: "checking", is_manual: 0 };
const SAVINGS  = { id: "acct-savings",  user_id: "user-1", type: "depository", subtype: "savings",  is_manual: 0 };
/** Unconnected brokerage — produces NO transactions, so contributions to it are
 *  only ever visible as a categorized checking outflow. */
const BROKERAGE_MANUAL = { id: "acct-brok", user_id: "user-1", type: "investment", subtype: "other", is_manual: 1 };

const SAVE_CAT = { id: "cat-save", user_id: "user-1" };

const coreRoutes: Array<[string, unknown[]]> = [];
const coreDb = {
  prepare: jest.fn((sql: string) => {
    const results = coreRoutes.find(([frag]) => sql.includes(frag))?.[1] ?? [];
    const stmt: Record<string, unknown> = {
      bind: jest.fn(() => stmt),
      all: jest.fn().mockResolvedValue({ results, meta: {}, success: true }),
    };
    return stmt;
  }),
};
const env = { DB_CORE: coreDb } as unknown as Parameters<typeof detectSavingsTransferForUsers>[1];

const TARGET = 153_125; // $1,531.25 — the real household's 25%-of-take-home target
const target = new Map([["user-1", TARGET]]);

function setup(opts: { accounts?: unknown[]; cats?: unknown[]; txns?: unknown[]; pairs?: unknown[] }) {
  coreRoutes.length = 0;
  ledgerRoutes.length = 0;
  coreRoutes.push(
    ["FROM accounts", opts.accounts ?? [CHECKING, SAVINGS]],
    ["FROM categories", opts.cats ?? [SAVE_CAT]],
  );
  ledgerRoutes.push(
    ["FROM transfer_pairs", opts.pairs ?? []],
    ["FROM transactions", opts.txns ?? []],
  );
}

beforeEach(() => jest.clearAllMocks());

test("bug 1+2 — sums biweekly transfers across the WHOLE month, not one txn in the first 5 days", async () => {
  // Two of these are $250 two days apart but are DIFFERENT transfers (a payroll
  // split into savings, and a contribution to an unconnected brokerage). With
  // no confirmed pair linking them, both must count.
  setup({
    txns: [
      // Four $250 legs on the 12th/14th and 26th/28th — every one of these was
      // invisible before: wrong amount AND outside the 5-day window.
      { user_id: "user-1", account_id: "acct-savings", category_id: null, amount_cents: -25_000, date: "2026-08-12" },
      { user_id: "user-1", account_id: "acct-savings", category_id: null, amount_cents: -25_000, date: "2026-08-26" },
      { user_id: "user-1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 25_000, date: "2026-08-14" },
      { user_id: "user-1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 25_000, date: "2026-08-28" },
    ],
  });

  const r = (await detectSavingsTransferForUsers(["user-1"], env, "2026-08-01", target)).get("user-1")!;

  expect(r.savedCents).toBe(100_000);
  expect(r.status).toBe("partial"); // $1,000 of $1,531 — real progress, not "nothing"
});

test("bug 3 — a payroll direct-deposit split into savings counts (never leaves checking)", async () => {
  setup({
    cats: [], // pure PYF user: no categories at all
    txns: [
      { user_id: "user-1", account_id: "acct-savings", category_id: "cat-paycheck", amount_cents: -150_000, date: "2026-08-13" },
    ],
  });

  const r = (await detectSavingsTransferForUsers(["user-1"], env, "2026-08-01", target)).get("user-1")!;

  expect(r.savedCents).toBe(150_000);
  expect(r.status).toBe("detected"); // within 5% of $1,531.25
  expect(r.detectedDate).toBe("2026-08-13");
});

test("a fully-connected transfer is counted ONCE, not twice", async () => {
  // Both legs carry the category and both land in the window. The CONFIRMED
  // pair is what proves they are one transfer — see the note in the detector
  // on why an amount+date heuristic is not safe here.
  setup({
    txns: [
      { id: "t-out", user_id: "user-1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 45_000, date: "2026-08-05" },
      { id: "t-in",  user_id: "user-1", account_id: "acct-savings",  category_id: null,       amount_cents: -45_000, date: "2026-08-05" },
    ],
    pairs: [{ outflow_txn_id: "t-out", inflow_txn_id: "t-in" }],
  });

  const r = (await detectSavingsTransferForUsers(["user-1"], env, "2026-08-01", target)).get("user-1")!;

  expect(r.savedCents).toBe(45_000); // not 90_000
});

test("a contribution to an UNCONNECTED destination counts via the categorized checking outflow", async () => {
  // Manual brokerage — no inflow leg exists anywhere, so the outflow is the
  // only evidence. Dropping it would erase real investing.
  setup({
    accounts: [CHECKING, BROKERAGE_MANUAL],
    txns: [
      { user_id: "user-1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 25_000, date: "2026-08-14" },
    ],
  });

  const r = (await detectSavingsTransferForUsers(["user-1"], env, "2026-08-01", target)).get("user-1")!;

  expect(r.savedCents).toBe(25_000);
});

test("a WITHDRAWAL out of savings is not counted as saving", async () => {
  // Money leaving the savings account toward checking. Neither an inflow to
  // wealth nor an outflow from checking — same direction rule as
  // lib/savings/earmarked.
  setup({
    txns: [
      { user_id: "user-1", account_id: "acct-savings",  category_id: "cat-save", amount_cents: 400_000, date: "2026-08-06" },
      { user_id: "user-1", account_id: "acct-checking", category_id: "cat-save", amount_cents: -400_000, date: "2026-08-06" },
    ],
  });

  const r = (await detectSavingsTransferForUsers(["user-1"], env, "2026-08-01", target)).get("user-1")!;

  expect(r.savedCents).toBe(0);
  expect(r.status).toBe("not_detected");
});

test("reaching the target flips to 'detected' and records the crossing date", async () => {
  setup({
    txns: [
      { user_id: "user-1", account_id: "acct-savings", category_id: null, amount_cents: -80_000, date: "2026-08-05" },
      { user_id: "user-1", account_id: "acct-savings", category_id: null, amount_cents: -80_000, date: "2026-08-19" },
    ],
  });

  const r = (await detectSavingsTransferForUsers(["user-1"], env, "2026-08-01", target)).get("user-1")!;

  expect(r.status).toBe("detected");
  expect(r.savedCents).toBe(160_000);
  expect(r.detectedDate).toBe("2026-08-19"); // the leg that crossed the line
});

test("no connected wealth account AND no categories → untrackable, never 'not_detected'", async () => {
  // Nothing observable. The copy for this state is "status unknown" — reporting
  // "not recorded" would assert something we cannot know.
  setup({ accounts: [CHECKING, BROKERAGE_MANUAL], cats: [], txns: [] });

  const r = (await detectSavingsTransferForUsers(["user-1"], env, "2026-08-01", target)).get("user-1")!;

  expect(r.status).toBe("untrackable");
  expect(r.savedCents).toBe(0);
});
