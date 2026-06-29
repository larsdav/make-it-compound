/**
 * Regression guard for the FI monthly-contribution wiring in
 * `getFreedomSnapshot` ([[lib/freedom-inputs]]).
 *
 * The bug: the FI projection sourced its monthly contribution from
 * `max(0, income − spend) + pretax`. Deliberate saving/investing TRANSFERS
 * (flow_role 'saving'/'investing') wash out of `income − spend` — they're
 * excluded from both income and spend — so a saver who moves money to a
 * brokerage every month had those contributions dropped entirely. A real
 * household saving ~21% (gross) showed a 45-year FI horizon because the engine
 * only saw their ~$373/mo of pre-tax 401k/HSA, not their ~$1,775/mo of transfers.
 *
 * The fix sources the contribution from the SAME `grossSavingsBreakdown`
 * (`totalSavedCents` = cash surplus + earmarked transfers + pre-tax) that powers
 * the savings-rate badge, so the rate and the FI date can't contradict. This test
 * reproduces the household's real shape (income < spend, but a healthy
 * `totalSavedCents` from transfers) and asserts the FI date is reachable and the
 * contribution equals `totalSavedCents` — which the old formula could not produce.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

jest.mock("@/lib/household", () => ({
  getHouseholdKey: () => Promise.resolve({ householdId: "hh" }),
  getHouseholdReadScope: () =>
    Promise.resolve({ userIds: ["u1"], isShared: false, ownerId: null, householdId: "hh" }),
  householdScopeSql: () => ({ whereClause: "user_id IN (?)", binds: ["u1"] }),
  sharedResourceWhere: () => ({ sql: "user_id = ?", binds: ["u1"] }),
}));

jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds: () => Promise.resolve([]),
  transferExclusionClause: () => ({ sql: "", binds: [] }),
  cashflowExclusionClauseForUsers: () => Promise.resolve({ sql: "", binds: [] }),
}));

jest.mock("@/lib/income", () => ({
  // Net income BELOW spend — the visible surplus is negative, exactly the case
  // where the old formula collapsed the contribution to pre-tax only.
  resolveMonthlyIncome: () => Promise.resolve({ monthlyIncomeCents: 694_496, source: "derived" }),
  // Household declared-income fallback (shared helper) — 0 here so the derived
  // value above wins, exactly as the inline query ({ total: 0 }) did before.
  sumHouseholdDeclaredIncomeCents: () => Promise.resolve(0),
}));

const TOTAL_SAVED_CENTS = 214_780; // cash 0 + earmarked $1,775 + pretax $373
const GROSS_RATE_PCT = 21;
jest.mock("@/lib/savings/rate", () => ({
  resolveGrossSavings: () =>
    Promise.resolve({ breakdown: { totalSavedCents: TOTAL_SAVED_CENTS, grossRatePct: GROSS_RATE_PCT } }),
}));

jest.mock("@/lib/debts", () => ({
  resolveDebtBalanceCents: ({ balanceCents }: { balanceCents: number }) => balanceCents,
}));

import { getFreedomSnapshot } from "@/lib/freedom-inputs";
import { yearsToTarget } from "@/lib/freedom";

const SPEND_PER_MONTH = 800_000;       // $8,000/mo recurring spend
const INVESTABLE = 15_959_904 + 3_675_219; // investment + depository ≈ $196k

function setup() {
  const env = createMockEnv();
  const coreStmt = (env.DB_CORE as unknown as { _stmt: { first: jest.Mock; all: jest.Mock } })._stmt;
  const ledgerStmt = (env.DB_LEDGER as unknown as { _stmt: { first: jest.Mock; all: jest.Mock } })._stmt;

  // DB_CORE: declared-income row (.first), then debts (.all) then accounts (.all).
  coreStmt.first.mockResolvedValue({ total: 0 });
  coreStmt.all
    .mockResolvedValueOnce({ results: [], meta: {}, success: true }) // no debts
    .mockResolvedValueOnce({
      results: [
        { type: "investment", bal: 15_959_904 },
        { type: "depository", bal: 3_675_219 },
      ],
      meta: {},
      success: true,
    });

  // DB_LEDGER trailing spend: six in-window months at a flat spend, plus a very
  // old first-transaction date so every window month counts as complete.
  const now = new Date();
  const rows = [];
  for (let k = 1; k <= 6; k++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1));
    rows.push({ month: d.toISOString().slice(0, 7), spend_cents: SPEND_PER_MONTH });
  }
  ledgerStmt.all.mockResolvedValue({ results: rows, meta: {}, success: true });
  ledgerStmt.first.mockResolvedValue({ first_date: "2000-01-01" });

  return { env };
}

test("FI contribution is sourced from gross-savings totalSavedCents (incl. earmarked transfers)", async () => {
  const { env } = setup();
  const snap = await getFreedomSnapshot("u1", env as unknown as Parameters<typeof getFreedomSnapshot>[1]);

  // The contribution feeding both the snapshot input and the FI result is the
  // gross-savings total — NOT the old (income − spend) surplus (which is ≤ 0 here).
  expect(snap.recompute.monthlyWealthContributionCents).toBe(TOTAL_SAVED_CENTS);
  expect(snap.freedom.financialIndependence?.monthlyContributionCents).toBe(TOTAL_SAVED_CENTS);

  // The badge value rides along on the snapshot from the same breakdown.
  expect(snap.savingsRatePct).toBe(GROSS_RATE_PCT);
});

test("FI date is reachable for a transfer-based saver whose visible surplus is negative", async () => {
  const { env } = setup();
  const snap = await getFreedomSnapshot("u1", env as unknown as Parameters<typeof getFreedomSnapshot>[1]);

  const fi = snap.freedom.financialIndependence;
  expect(fi).not.toBeNull();
  const years = fi?.years;
  expect(years).not.toBeNull();
  expect(typeof years).toBe("number");
  expect(years as number).toBeGreaterThan(0);
  expect(years as number).toBeLessThan(100);
  expect(fi?.date).not.toBeNull();

  // Contrast: the OLD formula collapsed to a near-zero contribution here (income
  // 694,496 < spend 800,000 → surplus 0). With a $0 contribution the same target
  // is NEVER reachable — yearsToTarget returns null — which is the 45-yr-or-worse
  // bug this fix removes.
  const fiNumber = fi?.fiNumberCents ?? 0;
  expect(fiNumber).toBeGreaterThan(0);
  expect(yearsToTarget(INVESTABLE, 0, fiNumber, 0.05)).toBeNull();
});

test("FI spend base excludes user-flagged one-offs (excluded_from_rate = 0)", async () => {
  const { env } = setup();
  await getFreedomSnapshot("u1", env as unknown as Parameters<typeof getFreedomSnapshot>[1]);

  const ledgerPrepare = (env.DB_LEDGER as unknown as { prepare: jest.Mock }).prepare;
  const spendSql = ledgerPrepare.mock.calls
    .map((c) => c[0] as string)
    .find((sql) => sql.includes("AS spend_cents"));
  expect(spendSql).toBeDefined();
  expect(spendSql).toContain("excluded_from_rate = 0");
});
