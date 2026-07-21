/**
 * Contribution-limits freshness guard (the /app/plan waterfall).
 *
 * The whole point: CONTRIBUTION_LIMITS is a hand-maintained yearly table and
 * a stale year actively misleads (excess-contribution decisions get made off
 * displayed maxes). This test FAILS THE SUITE every January until someone
 * adds the new year's row from the IRS announcements — the same
 * forced-update pattern as __tests__/build-env.test.ts.
 */

import { CONTRIBUTION_LIMITS, contributionLimitsFor } from "@/lib/planning/limits";

describe("contribution limits table", () => {
  it("has a row for the CURRENT year (add the new year's IRS limits — see lib/planning/limits.ts)", () => {
    const year = new Date().getFullYear();
    expect(contributionLimitsFor(year)).not.toBeNull();
  });

  it("every row is internally sane (positive, family HSA > self HSA, year matches key)", () => {
    for (const [key, row] of Object.entries(CONTRIBUTION_LIMITS)) {
      expect(row.year).toBe(Number(key));
      expect(row.limit401kCents).toBeGreaterThan(0);
      expect(row.limitIraCents).toBeGreaterThan(0);
      expect(row.limitHsaFamilyCents).toBeGreaterThan(row.limitHsaSelfCents);
      expect(row.catchUp401kCents).toBeGreaterThan(0);
      expect(row.catchUpIraCents).toBeGreaterThan(0);
      expect(row.catchUpHsaCents).toBeGreaterThan(0);
    }
  });

  it("unknown years return null (no silent prior-year fallback)", () => {
    expect(contributionLimitsFor(1999)).toBeNull();
  });
});
