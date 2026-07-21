/**
 * IRS contribution limits by tax year — the waterfall's "max the HSA / max
 * the 401k" targets on /app/plan.
 *
 * ⚠ MAINTENANCE CONTRACT: add the new year's row every January (limits are
 * announced by the IRS each fall). A STALE TABLE ACTIVELY MISLEADS — someone
 * could make an excess-contribution decision off it — so the guard test
 * (__tests__/lib/planning/limits.test.ts) FAILS THE SUITE in January until
 * the current year's row exists. Sources: the annual IRS news releases
 * (401k/IRA: "401(k) limit increases…"; HSA: Rev. Proc. for the year).
 * Displayed figures always carry the year label and a "verify at irs.gov"
 * footnote — informational, not advice.
 *
 * All values integer cents. Catch-up ages: 50+ (401k/IRA), 55+ (HSA).
 */

export interface ContributionLimits {
  year:                  number;
  limit401kCents:        number; // employee elective deferral (401k/403b/most 457b)
  catchUp401kCents:      number; // additional, age 50+
  limitIraCents:         number; // Traditional + Roth combined
  catchUpIraCents:       number; // additional, age 50+
  limitHsaSelfCents:     number; // self-only HDHP coverage
  limitHsaFamilyCents:   number; // family HDHP coverage
  catchUpHsaCents:       number; // additional, age 55+
}

export const CONTRIBUTION_LIMITS: Record<number, ContributionLimits> = {
  2026: {
    year:                2026,
    limit401kCents:      24_500_00,
    catchUp401kCents:     8_000_00,
    limitIraCents:        7_500_00,
    catchUpIraCents:      1_100_00,
    limitHsaSelfCents:    4_400_00,
    limitHsaFamilyCents:  8_750_00,
    catchUpHsaCents:      1_000_00,
  },
};

/** Limits for a year, or null when the table hasn't been updated — callers
 *  must render a "limits unavailable for <year>" state, never fall back to a
 *  prior year's numbers silently. */
export function contributionLimitsFor(year: number): ContributionLimits | null {
  return CONTRIBUTION_LIMITS[year] ?? null;
}
