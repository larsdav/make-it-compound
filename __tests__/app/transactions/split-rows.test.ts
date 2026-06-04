/**
 * Regression test for the default split rows.
 *
 * The original bug: `makeSplitRows` halved the amount with
 * `(amountCents / 200).toFixed(2)` and used that string for BOTH rows. On any
 * odd-cent total (e.g. $10.01) the leftover penny was dropped, so the two
 * rows summed to one cent LESS than the parent. The split editor's client-side
 * "amounts must total X" guard then rejected the save the moment it opened —
 * surfacing to the user as "unable to split, not set up correctly".
 *
 * The invariant under test: the default rows ALWAYS sum back to the exact
 * absolute amount, for odd and even totals alike.
 */

import { makeSplitRows } from "@/app/(app)/app/transactions/TransactionRow";

function sumCents(rows: { amount: string }[]): number {
  return rows.reduce((s, r) => s + Math.round(parseFloat(r.amount || "0") * 100), 0);
}

describe("makeSplitRows", () => {
  it.each([
    1000,   // $10.00 — even, splits cleanly
    2500,   // $25.00
    1001,   // $10.01 — the original failing case
    777,    // $7.77
    3333,   // $33.33
    1,      // $0.01 — minimal odd
    3,      // $0.03
    99999,  // $999.99 — large odd
  ])("default rows for %d cents sum back to the exact total", (cents) => {
    const rows = makeSplitRows(cents);
    expect(sumCents(rows)).toBe(Math.abs(cents));
  });

  it("uses the absolute amount for income (negative) rows", () => {
    const rows = makeSplitRows(-1001);
    expect(sumCents(rows)).toBe(1001);
  });

  it("always produces exactly two rows", () => {
    expect(makeSplitRows(1001)).toHaveLength(2);
  });

  it("gives the remainder cent to the first row", () => {
    const [first, second] = makeSplitRows(1001);
    expect(first!.amount).toBe("5.01");
    expect(second!.amount).toBe("5.00");
  });
});
