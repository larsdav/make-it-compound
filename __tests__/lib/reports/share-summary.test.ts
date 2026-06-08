import { buildShareSummary, savingsRatePct } from "@/lib/reports/share-summary";

describe("savingsRatePct", () => {
  it("returns null when income is zero", () => {
    expect(savingsRatePct(100_00, 0)).toBeNull();
  });
  it("computes a whole-percent rate", () => {
    expect(savingsRatePct(280_000, 800_000)).toBe(35);
  });
});

describe("buildShareSummary", () => {
  it("leads with the month label and savings rate", () => {
    const s = buildShareSummary({
      label: "May 2026",
      totalSavedCents: 280_000,
      totalIncomeCents: 800_000,
      safeToSpendCents: 150_000,
      biggestWinTitle: "Paid off a card",
    });
    expect(s).toContain("My May 2026 money snapshot");
    expect(s).toContain("35% savings rate");
    expect(s).toContain("🏆 Paid off a card");
    expect(s).toContain("safe to spend");
    expect(s).toContain("Make It Compound");
  });

  it("omits the savings-rate line when income is unknown but still reports saved", () => {
    const s = buildShareSummary({
      label: "Jun 2026",
      totalSavedCents: 50_000,
      totalIncomeCents: 0,
      safeToSpendCents: null,
      biggestWinTitle: null,
    });
    expect(s).not.toContain("savings rate");
    expect(s).toContain("Saved $500 this month");
    expect(s).not.toContain("safe to spend");
  });

  it("omits the win line when there is no win", () => {
    const s = buildShareSummary({
      label: "Jul 2026",
      totalSavedCents: 0,
      totalIncomeCents: 400_000,
      safeToSpendCents: null,
      biggestWinTitle: null,
    });
    expect(s).not.toContain("🏆");
  });

  it("rounds cents to whole dollars in the summary", () => {
    const s = buildShareSummary({
      label: "Aug 2026",
      totalSavedCents: 123_456,
      totalIncomeCents: 500_000,
      safeToSpendCents: null,
      biggestWinTitle: null,
    });
    expect(s).toContain("$1,235"); // 123456 cents → $1,234.56 → rounds to 1,235
  });
});
