/**
 * Regression guard for the earmarked saving/investing aggregation shared by
 * `resolveGrossSavings` ([[lib/savings/rate]]) and `getWealthBuildingTotals`
 * ([[lib/wealth-building]]) via [[lib/savings/earmarked]].
 *
 * Three bugs are pinned here, in the order they were found:
 *
 *  1. NETTING. A naive `SUM(amount_cents)` cancels a fully-connected transfer's
 *     funding outflow (+) against its destination inflow (−) to $0, so a real
 *     $500/mo saved read as 0% saved. Fixed by counting only positive legs.
 *
 *  2. OVER-CORRECTION. `amount_cents > 0` means "money left SOME account", which
 *     is not the same as "money moved toward savings": a WITHDRAWAL out of a
 *     linked savings account is a positive leg in that account, and tagging it
 *     with the same saving category credited it as saving. Found in production —
 *     $5,500 withdrawn read as $5,500 saved and inflated the rate 21% → 28%.
 *
 *  3. THE WRONG FIX FOR (2). Excluding savings/investment accounts outright was
 *     tried and reverted: it deletes real funding legs that merely ORIGINATE in
 *     a wealth account (savings → brokerage). The destination decides, not the
 *     source — that is what the tests below lock in, so (2) can't be "fixed"
 *     back into (3).
 *
 * Plus direct-deposit splits: income landing straight in a linked savings
 * account is saved, but carries an income category and a negative amount, so
 * the transfer-shaped aggregation cannot see it at all.
 *
 * D1 is mocked (it can't run the SQL), so these verify the WIRING + the
 * direction decision, not SQL semantics. The mock routes by SQL text because
 * the resolver now issues several dependent queries.
 */

const scopeUserIds = ["user-1"];
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: () =>
    Promise.resolve({ userIds: scopeUserIds, isShared: false, ownerId: null, householdId: null }),
  householdScopeSql: () => ({ whereClause: "user_id IN (?)", binds: [...scopeUserIds] }),
}));

jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds: () => Promise.resolve([]),
  transferExclusionClause: () => ({ sql: "", binds: [] }),
  cashflowExclusionClauseForUsers: () => Promise.resolve({ sql: "", binds: [] }),
}));

const mockLoadHouseholdPretax = jest.fn();
jest.mock("@/lib/savings/pretax", () => ({
  loadHouseholdPretax: () => mockLoadHouseholdPretax(),
}));

import { resolveGrossSavings } from "@/lib/savings/rate";

/** Route a mock D1 binding's results by SQL text. First matching rule wins. */
function routingDb(rules: Array<[RegExp, unknown[]]>) {
  const seen: string[] = [];
  const db = {
    prepare: jest.fn((sql: string) => {
      seen.push(sql);
      const hit = rules.find(([re]) => re.test(sql));
      const results = hit ? hit[1] : [];
      const stmt: Record<string, unknown> = {
        bind: jest.fn(() => stmt),
        all: jest.fn().mockResolvedValue({ results, meta: {}, success: true }),
        first: jest.fn().mockResolvedValue(null),
        run: jest.fn().mockResolvedValue({ success: true, meta: { changes: 0 } }),
      };
      return stmt;
    }),
    batch: jest.fn().mockResolvedValue([]),
    withSession: jest.fn(),
    exec: jest.fn(),
    dump: jest.fn(),
  };
  return { db, seen };
}

const ACCOUNTS = [
  { id: "acct-checking", type: "depository", subtype: "checking" },   // funds spending
  { id: "acct-savings", type: "depository", subtype: "savings" },     // holds wealth
  { id: "acct-brokerage", type: "investment", subtype: "other" },     // holds wealth
];

const CAT_SAVE = { id: "cat-save", flow_role: "saving" };
const CAT_INV = { id: "cat-inv", flow_role: "investing" };

/** Build an env whose two bindings answer the resolver's dependent queries. */
function buildEnv(opts: {
  ewbCats?: unknown[];
  legs?: unknown[];
  pairs?: unknown[];
  pairedInflowAccounts?: unknown[];
  opposingLegs?: unknown[];
  incomeCats?: unknown[];
  incomeDeposits?: unknown[];
}) {
  const core = routingDb([
    [/FROM categories[\s\S]*is_income = 1/, opts.incomeCats ?? []],
    [/FROM categories/, opts.ewbCats ?? []],
    [/FROM accounts/, ACCOUNTS],
  ]);
  const ledger = routingDb([
    [/FROM transfer_pairs/, opts.pairs ?? []],
    [/SELECT id, account_id FROM transactions/, opts.pairedInflowAccounts ?? []],
    [/SUM\(-amount_cents\)/, opts.incomeDeposits ?? []],
    [/amount_cents IN \(/, opts.opposingLegs ?? []],
    [/amount_cents > 0[\s\S]*category_id IN/, opts.legs ?? []],
  ]);
  const env = { DB_CORE: core.db, DB_LEDGER: ledger.db } as unknown as Parameters<
    typeof resolveGrossSavings
  >[1];
  return { env, core, ledger };
}

// One completed prior month so the window has activity and div === 1, letting
// the raw cents fall through to the component values unaveraged.
const monthlyRows = [{ month: "2000-01", income: 600_000, expense: 590_000 }];

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadHouseholdPretax.mockResolvedValue({
    four01kCents: 0, matchCents: 0, hsaCents: 0,
    grossIncomeCents: 0, declaredTakeHomeCents: 0, totalCents: 0, hasData: false,
  });
});

test("bug 1 — credits the funding outflow leg instead of netting it to zero", async () => {
  // Checking → savings. The destination inflow leg is negative and never
  // selected, so the pair can't cancel itself.
  const { env, ledger } = buildEnv({
    ewbCats: [CAT_SAVE],
    legs: [{ id: "t1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 50_000, date: "2000-01-10" }],
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(ledger.seen.some((s) => /amount_cents > 0/.test(s))).toBe(true);
  expect(r.breakdown.components.savingsTransferCents).toBe(50_000);
});

test("bug 2 — a withdrawal OUT of a linked savings account is not credited as saving", async () => {
  // +150k in the savings account = money leaving savings; its counterpart lands
  // in checking. This is a withdrawal, not a contribution.
  const { env } = buildEnv({
    ewbCats: [CAT_SAVE],
    legs: [{ id: "t-wd", account_id: "acct-savings", category_id: "cat-save", amount_cents: 150_000, date: "2000-01-16" }],
    opposingLegs: [
      { id: "t-wd-in", account_id: "acct-checking", category_id: null, amount_cents: -150_000, date: "2000-01-16" },
    ],
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(r.breakdown.components.savingsTransferCents).toBe(0);
});

test("bug 3 — a contribution that ORIGINATES in a wealth account still counts", async () => {
  // Savings → brokerage. The outflow leg lives in a savings-subtype account, so
  // a blanket "exclude wealth accounts" filter would wrongly delete it. The
  // destination is a wealth account, so it is real investing.
  const { env } = buildEnv({
    ewbCats: [CAT_INV],
    legs: [{ id: "t-inv", account_id: "acct-savings", category_id: "cat-inv", amount_cents: 30_000, date: "2000-01-20" }],
    opposingLegs: [
      { id: "t-inv-in", account_id: "acct-brokerage", category_id: null, amount_cents: -30_000, date: "2000-01-20" },
    ],
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(r.breakdown.components.investTransferCents).toBe(30_000);
  expect(r.breakdown.components.savingsTransferCents).toBe(0);
});

test("resolves direction from a confirmed transfer pair in preference to the heuristic", async () => {
  // The pair says the money landed in checking (a withdrawal), while a
  // same-amount decoy sits in the brokerage. The pair must win.
  const { env } = buildEnv({
    ewbCats: [CAT_SAVE],
    legs: [{ id: "t-wd", account_id: "acct-savings", category_id: "cat-save", amount_cents: 80_000, date: "2000-01-05" }],
    pairs: [{ outflow_txn_id: "t-wd", inflow_txn_id: "t-wd-in" }],
    pairedInflowAccounts: [{ id: "t-wd-in", account_id: "acct-checking" }],
    opposingLegs: [
      { id: "decoy", account_id: "acct-brokerage", category_id: null, amount_cents: -80_000, date: "2000-01-05" },
    ],
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(r.breakdown.components.savingsTransferCents).toBe(0);
});

test("an unpaired wealth-account leg with no discoverable counterpart is still counted", async () => {
  // Rule 3: we can't prove it's a withdrawal, so fail toward the prior
  // behaviour rather than silently zeroing a real transfer.
  const { env } = buildEnv({
    ewbCats: [CAT_SAVE],
    legs: [{ id: "t-lone", account_id: "acct-savings", category_id: "cat-save", amount_cents: 40_000, date: "2000-01-09" }],
    opposingLegs: [],
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(r.breakdown.components.savingsTransferCents).toBe(40_000);
});

test("credits a paycheck split deposited straight into a linked savings account", async () => {
  // Income category + negative amount + a wealth destination: invisible to the
  // transfer-shaped aggregation, but it is money saved.
  const { env } = buildEnv({
    ewbCats: [],
    incomeCats: [{ id: "cat-paycheck" }],
    incomeDeposits: [{ account_id: "acct-savings", cents: 25_000 }],
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(r.breakdown.components.savingsTransferCents).toBe(25_000);
});

test("a direct deposit into an investment account is bucketed as investing", async () => {
  const { env } = buildEnv({
    ewbCats: [],
    incomeCats: [{ id: "cat-paycheck" }],
    incomeDeposits: [{ account_id: "acct-brokerage", cents: 15_000 }],
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(r.breakdown.components.investTransferCents).toBe(15_000);
  expect(r.breakdown.components.savingsTransferCents).toBe(0);
});

test("its own cash-flow query excludes user-marked one-offs (excluded_from_rate = 0)", async () => {
  // No monthlyRows → the resolver runs its own cash-flow aggregate, which must
  // drop transactions flagged excluded_from_rate (migration 0067).
  const { env, ledger } = buildEnv({ ewbCats: [] });
  await resolveGrossSavings("user-1", env); // omit monthlyRows

  const cashFlowSql = ledger.seen.find((s) => s.includes("AS income") && s.includes("AS expense"));
  expect(cashFlowSql).toBeDefined();
  expect(cashFlowSql).toContain("excluded_from_rate = 0");
});
