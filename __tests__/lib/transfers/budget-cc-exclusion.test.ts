/**
 * Regression test: a depository→credit-card Plaid payment must never
 * appear in budget spend aggregations.
 *
 * Scenario being defended:
 *   1. User buys $15.99 of Netflix on their credit card → counts as spending.
 *   2. User pays the credit card $150 from checking → Plaid creates a
 *      LOAN_PAYMENTS-tagged row. detectSystemCategory tags it with the
 *      user's `ccPaymentId` (kind='transfer') system category.
 *   3. The budget page calls `getTransferCategoryIds` + `transferExclusionClause`
 *      and joins the snippet into the spend query.
 *
 * If anyone ever drops the exclusion clause, the $150 payment would land
 * in the budget's spendByCat map and the user would see ~$165 of spending
 * for a single $15.99 real purchase. This test pins the contract.
 */

import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const dbCore = mockD1Database();
const env = { DB_CORE: dbCore } as unknown as Parameters<typeof getTransferCategoryIds>[1];

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: () => Promise.resolve(env),
  getEnv:      () => env,
}));

import {
  getTransferCategoryIds,
  transferExclusionClause,
} from "@/lib/categories/system";

interface FakeTxn {
  id:           string;
  category_id:  string | null;
  amount_cents: number;
}

/** Simulate the budget page's spend query: filters by user, date range,
 *  AND the transfer exclusion. Returns rows the query would yield. */
function simulateBudgetQuery(
  rows:         FakeTxn[],
  transferIds:  string[],
): FakeTxn[] {
  const { binds } = transferExclusionClause(transferIds);
  const excluded = new Set(binds);
  return rows.filter((r) => r.category_id === null || !excluded.has(r.category_id));
}

describe("budget — credit-card payment exclusion", () => {
  it("keeps the Netflix purchase and excludes the CC payment", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "cc-pay" }, { id: "acct-xfer" }],
      success: true,
      meta:    {},
    });
    const transferIds = await getTransferCategoryIds("user-1", env);

    const rows: FakeTxn[] = [
      { id: "t1", category_id: "streaming", amount_cents: 1599 },   // Netflix
      { id: "t2", category_id: "cc-pay",    amount_cents: 15000 },  // CC payment from checking
    ];

    const survivors = simulateBudgetQuery(rows, transferIds);
    const total = survivors.reduce((s, r) => s + r.amount_cents, 0);

    expect(survivors.map((r) => r.id)).toEqual(["t1"]);
    expect(total).toBe(1599);
  });

  it("excludes both account-transfer legs (checking→savings)", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "cc-pay" }, { id: "acct-xfer" }],
      success: true,
      meta:    {},
    });
    const transferIds = await getTransferCategoryIds("user-1", env);

    const rows: FakeTxn[] = [
      { id: "out", category_id: "acct-xfer", amount_cents:  500000 },  // leg out of checking
      { id: "in",  category_id: "acct-xfer", amount_cents: -500000 },  // leg into savings
      { id: "real", category_id: "groceries", amount_cents: 8500 },
    ];

    const survivors = simulateBudgetQuery(rows, transferIds);
    expect(survivors.map((r) => r.id)).toEqual(["real"]);
  });

  it("keeps uncategorized (null category) rows — pairing heuristic still has a chance to claim them", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "cc-pay" }],
      success: true,
      meta:    {},
    });
    const transferIds = await getTransferCategoryIds("user-1", env);

    const rows: FakeTxn[] = [
      { id: "uncat", category_id: null,     amount_cents: 2500 },
      { id: "cc",    category_id: "cc-pay", amount_cents: 12000 },
    ];

    const survivors = simulateBudgetQuery(rows, transferIds);
    expect(survivors.map((r) => r.id)).toEqual(["uncat"]);
  });

  it("emits a SQL clause that the SQLite engine would honor (smoke check)", () => {
    const { sql, binds } = transferExclusionClause(["cc-pay", "acct-xfer"]);
    expect(sql).toMatch(/AND \(category_id IS NULL OR category_id NOT IN \(\?,\?\)\)/);
    expect(binds).toEqual(["cc-pay", "acct-xfer"]);
  });
});
