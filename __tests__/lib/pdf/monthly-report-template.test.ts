/**
 * renderMonthlyReportPdfHtml — the branded monthly-report PDF template.
 *
 *   1. Produces a self-contained HTML document with the key figures
 *   2. Escapes user-controlled strings (category names, win copy)
 *   3. Renders gracefully with empty categories / goals / null win
 */

import { renderMonthlyReportPdfHtml } from "@/lib/pdf/templates";
import type { MonthlyReport } from "@/lib/reports/monthly";

function baseReport(overrides: Partial<MonthlyReport> = {}): MonthlyReport {
  return {
    month:            "2026-05",
    label:            "May 2026",
    headline:         "A solid month — you saved more than you spent.",
    totalIncomeCents: 800000,
    totalSpentCents:  520000,
    totalSavedCents:  280000,
    safeToSpendCents: 150000,
    topCategories: [
      { name: "Groceries", spentCents: 60000, budgetedCents: 50000, deltaCents: 10000 },
      { name: "Dining",    spentCents: 30000, budgetedCents: 40000, deltaCents: -10000 },
    ],
    biggestWin:       { title: "Paid off a card", narrative: "Closed the Visa balance." },
    goalProgress: [
      { title: "Emergency fund", currentCents: 500000, targetCents: 1000000, percent: 50 },
    ],
    healthScore:      82,
    prevHealthScore:  74,
    coachInsight:     "Your spending was concentrated in groceries.",
    nextMonthPreview: "Aim to keep groceries 10% under last month.",
    generatedAt:      "2026-06-01T07:00:00.000Z",
    method:           null,
    methodName:       null,
    methodSummary:    null,
    ...overrides,
  };
}

describe("renderMonthlyReportPdfHtml", () => {
  it("renders a full HTML document with key figures", () => {
    const html = renderMonthlyReportPdfHtml(baseReport(), "Dana");
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("May 2026");
    expect(html).toContain("A solid month");
    expect(html).toContain("Groceries");
    expect(html).toContain("Emergency fund");
    expect(html).toContain("Paid off a card");
    expect(html).toContain("82/100");
    expect(html).toContain("Dana");
    // Income / spent / saved formatted as currency.
    expect(html).toContain("$8,000");
    expect(html).toContain("$5,200");
    expect(html).toContain("$2,800");
  });

  it("escapes user-controlled strings", () => {
    const html = renderMonthlyReportPdfHtml(
      baseReport({
        topCategories: [{ name: "<script>x</script>", spentCents: 100, budgetedCents: 0, deltaCents: 100 }],
        biggestWin:    { title: "<b>win</b>", narrative: "a & b < c" },
      }),
      "<i>Dana</i>",
    );
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;b&gt;win&lt;/b&gt;");
    expect(html).toContain("&lt;i&gt;Dana&lt;/i&gt;");
  });

  it("renders with no categories, no goals, and no win", () => {
    const html = renderMonthlyReportPdfHtml(
      baseReport({ topCategories: [], goalProgress: [], biggestWin: null, healthScore: null }),
      "Dana",
    );
    expect(html).toContain("No tracked spending this month.");
    expect(html).toContain("No active goals yet.");
    expect(html).toContain("Your first budget health score lands soon.");
    // No win band when biggestWin is null.
    expect(html).not.toContain("Biggest win of the month");
  });
});
