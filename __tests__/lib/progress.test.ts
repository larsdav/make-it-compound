/**
 * Pure streak/window logic behind the Progress surface (lib/progress).
 * The tolerance-band contract lives here: `null` (no data) PAUSES a run —
 * only an actual failure (over budget / sub-70 week) breaks it.
 */

import { computeRuns, completedMonthKeys } from "@/lib/progress";
import { BADGES } from "@/lib/achievements/badges";

describe("computeRuns", () => {
  it("counts an unbroken run as both current and best", () => {
    expect(computeRuns([true, true, true])).toEqual({ current: 3, best: 3 });
  });

  it("a failure breaks the run", () => {
    expect(computeRuns([true, true, false, true])).toEqual({ current: 1, best: 2 });
  });

  it("null (no data) pauses — bridges a run instead of breaking it", () => {
    expect(computeRuns([true, null, true, true])).toEqual({ current: 3, best: 3 });
  });

  it("trailing nulls don't reset the current run", () => {
    expect(computeRuns([true, true, null])).toEqual({ current: 2, best: 2 });
  });

  it("current run is 0 when the latest data point is a failure", () => {
    expect(computeRuns([true, false, null])).toEqual({ current: 0, best: 1 });
  });

  it("all-null and empty inputs are zero, not errors", () => {
    expect(computeRuns([null, null])).toEqual({ current: 0, best: 0 });
    expect(computeRuns([])).toEqual({ current: 0, best: 0 });
  });
});

describe("completedMonthKeys", () => {
  it("returns the trailing N completed months, oldest first, excluding the current month", () => {
    const keys = completedMonthKeys(12, new Date("2026-07-09T12:00:00Z"));
    expect(keys).toHaveLength(12);
    expect(keys[0]).toBe("2025-07");
    expect(keys[11]).toBe("2026-06");
    expect(keys).not.toContain("2026-07");
  });

  it("handles the January boundary", () => {
    const keys = completedMonthKeys(3, new Date("2026-01-15T12:00:00Z"));
    expect(keys).toEqual(["2025-10", "2025-11", "2025-12"]);
  });
});

describe("badge catalog", () => {
  it("keys are unique (the ledger PK depends on it)", () => {
    const keys = BADGES.map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("every badge has emoji, copy, and a known category", () => {
    for (const b of BADGES) {
      expect(b.emoji.length).toBeGreaterThan(0);
      expect(b.title.length).toBeGreaterThan(0);
      expect(b.description.length).toBeGreaterThan(0);
      expect(["journey", "consistency", "milestones"]).toContain(b.category);
    }
  });
});
