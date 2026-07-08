/**
 * Regression guard for the "mobile" fix group: goal target-date and pay-schedule
 * payday editors must seed their DateField from a wire "YYYY-MM-DD" string via
 * parseApiDate (LOCAL), NOT new Date(str) (UTC midnight → a day early in US
 * zones). Both screens serialize the picked Date back with the same local
 * getFullYear/getMonth/getDate formatter, so seed→serialize MUST round-trip the
 * original string in every timezone — otherwise an edit-without-repick silently
 * drifts the date back a day (and across a month boundary, e.g. 2026-12-01 →
 * 2026-11-30), changing goal pacing / pay-period alignment.
 *
 * This locks the pure seed↔serialize contract both call sites rely on
 * (GoalFormSheet.tsx, settings/pay-schedule.tsx). It is timezone-independent:
 * parseApiDate builds a local-midnight Date and the serializer reads local
 * components, so they are exact inverses everywhere. The buggy new Date(str)
 * path would only round-trip in UTC/positive offsets.
 */

import { describe, expect, it } from "vitest";
import { parseApiDate } from "@compound/shared";

/** The exact local serializer used by both mobile date editors. */
function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

describe("mobile date-seed round-trip (goal targetDate / pay-schedule anchorDate)", () => {
  it("seed(parseApiDate)→serialize round-trips the wire string with no day drift", () => {
    for (const wire of ["2026-06-09", "2026-01-15", "2026-07-01", "2026-12-31"]) {
      expect(isoDate(parseApiDate(wire))).toBe(wire);
    }
  });

  it("does not drift across a month boundary (the 2026-12-01 → 2026-11-30 case)", () => {
    expect(isoDate(parseApiDate("2026-12-01"))).toBe("2026-12-01");
    expect(isoDate(parseApiDate("2026-11-01"))).toBe("2026-11-01");
  });
});
