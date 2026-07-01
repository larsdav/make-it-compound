/**
 * renderMonthlyReportPdfHtml — the branded monthly-report PDF template.
 *
 *   1. Produces a self-contained HTML document with the key figures
 *   2. Escapes user-controlled strings (category names, win copy)
 *   3. Renders gracefully with empty categories / goals / null win
 */

import { renderMonthlyReportPdfHtml } from "@/lib/pdf/templates";
import { renderMonthlyReportHtml } from "@/lib/email/templates/monthly-report";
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
    showBudgetComparison: true,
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

  it("carries the brand name and tagline in the eyebrow and footer", () => {
    const html = renderMonthlyReportPdfHtml(baseReport(), "Dana");
    expect(html).toContain("MAKE IT COMPOUND · MONTHLY REPORT");
    expect(html).toContain("Make It Compound · Every dollar, building on the last.");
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

  // Regression (2026-06-24): method users (PYF/zero-based/envelope) have no
  // legacy `budgets` rows, so every top category had budgetedCents = 0 and the
  // report labeled them ALL "over budget". With no budget, show no over/under.
  it("does not label a category over/under when it has no budget", () => {
    const noBudget = baseReport({
      topCategories: [
        { name: "Groceries", spentCents: 60000, budgetedCents: 0, deltaCents: 60000 },
        { name: "Dining",    spentCents: 30000, budgetedCents: 0, deltaCents: 30000 },
      ],
    });
    const pdf = renderMonthlyReportPdfHtml(noBudget, "Dana");
    expect(pdf).toContain("Groceries");
    expect(pdf).toContain("$600"); // spend still shown
    expect(pdf).not.toContain("over budget");
    expect(pdf).not.toContain("under budget");

    const email = renderMonthlyReportHtml({ report: noBudget, firstName: "Dana", siteUrl: "https://makeitcompound.com", unsubToken: "tok" });
    expect(email).toContain("Groceries");
    expect(email).not.toContain("over budget");
    expect(email).not.toContain("under budget");
  });

  it("still labels over/under when the category has a real budget", () => {
    const pdf = renderMonthlyReportPdfHtml(baseReport(), "Dana");
    expect(pdf).toContain("over budget");  // Groceries 60k vs 50k
    expect(pdf).toContain("under budget"); // Dining 30k vs 40k
  });

  // Regression (2026-07-01): a Pay-Yourself-First user whose STALE classic
  // `budgets` rows survived the method switch had budgetedCents > 0 on the row,
  // so the budgetedCents>0 guard alone still leaked "over/under budget" for a
  // method user (the "Daycare $174 under budget" bug). showBudgetComparison
  // (false for any active method) must suppress the verdict regardless.
  it("suppresses over/under for a method user even with stale budget rows", () => {
    const pyf = baseReport({
      method: "pay_yourself_first",
      methodName: "Pay Yourself First",
      showBudgetComparison: false,
      topCategories: [
        { name: "Daycare",   spentCents: 132600, budgetedCents: 150000, deltaCents: -17400 },
        { name: "Groceries", spentCents: 99700,  budgetedCents: 80000,  deltaCents: 19700 },
        { name: "Shopping",  spentCents: 86600,  budgetedCents: 0,      deltaCents: 86600 },
      ],
    });
    const pdf = renderMonthlyReportPdfHtml(pyf, "David");
    expect(pdf).toContain("Daycare");
    expect(pdf).toContain("$1,326"); // spend still shown
    expect(pdf).not.toContain("over budget");
    expect(pdf).not.toContain("under budget");

    const email = renderMonthlyReportHtml({ report: pyf, firstName: "David", siteUrl: "https://makeitcompound.com", unsubToken: "tok" });
    expect(email).not.toContain("over budget");
    expect(email).not.toContain("under budget");
  });
});
