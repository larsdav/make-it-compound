import { renderClientSnapshotHtml, type ClientSnapshotPdfInput } from "@/lib/pdf/templates";

function base(overrides: Partial<ClientSnapshotPdfInput> = {}): ClientSnapshotPdfInput {
  return {
    clientName:         "Jordan Rivera",
    totalAssetsCents:   5_000_00,
    totalDebtCents:     1_200_00,
    totalBudgetedCents: 3_000_00,
    accounts: [{ name: "Checking", subtype: "checking", balanceCents: 2_000_00 }],
    goals: [{ name: "Emergency Fund", emoji: "🛟", currentCents: 1_000_00, targetCents: 5_000_00, pct: 20, onTrack: true }],
    ...overrides,
  };
}

describe("renderClientSnapshotHtml", () => {
  it("renders the client name and net worth", () => {
    const html = renderClientSnapshotHtml(base());
    expect(html).toContain("Jordan Rivera");
    // net worth = 5000 - 1200 = 3800
    expect(html).toContain("$3,800");
  });

  it("includes a 6-month trend section when spendingTrend is provided", () => {
    const html = renderClientSnapshotHtml(base({
      spendingTrend: [
        { month: "2026-01", income: 800_00, expense: 600_00 },
        { month: "2026-02", income: 800_00, expense: 900_00 },
      ],
    }));
    expect(html).toContain("6-month trend");
    expect(html).toContain("Net saved");
    expect(html).toContain("Jan 26");
    expect(html).toContain("Feb 26");
  });

  it("omits the trend section when spendingTrend is empty or absent", () => {
    expect(renderClientSnapshotHtml(base({ spendingTrend: [] }))).not.toContain("6-month trend");
    expect(renderClientSnapshotHtml(base())).not.toContain("6-month trend");
  });

  it("shows a positive net for a surplus month and negative for a deficit month", () => {
    const html = renderClientSnapshotHtml(base({
      spendingTrend: [
        { month: "2026-03", income: 1_000_00, expense: 700_00 }, // +300
        { month: "2026-04", income: 1_000_00, expense: 1_250_00 }, // −250
      ],
    }));
    expect(html).toContain("+$300");
    expect(html).toContain("−$250");
  });
});
