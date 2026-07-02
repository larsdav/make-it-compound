/**
 * Email conventions guard (2026-06-23).
 *
 * Enforces cross-cutting email rules so they can't silently regress:
 *   • Every email shell ends with the brand tagline (user directive — pattern
 *     going forward).
 *   • Consumer emails carry a branded header + a plain-text alternative + a
 *     branded button color (no off-brand greens).
 *   • The monthly-report template renders with tagline + unsubscribe and no
 *     unreplaced template tokens.
 *
 * Source-level assertions mirror the readSource pattern in bug-regression.test.ts
 * (the consumer `renderEmail` isn't exported and pulls env/AI deps, so we guard
 * the shared shell at the source level instead of executing every case).
 */
import { readFileSync } from "fs";
import { join } from "path";
import { renderMonthlyReportHtml, renderMonthlyReportText } from "@/lib/email/templates/monthly-report";
import type { MonthlyReport } from "@/lib/reports/monthly";

function src(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const TAGLINE = "Every dollar, building on the last.";

describe("email tagline convention", () => {
  it("consumer email shell (queue-consumer wrap) includes the tagline", () => {
    expect(src("src/workers/queue-consumer.ts")).toContain(TAGLINE);
  });

  it("transactional templates (lib/email.ts) include the tagline in every footer", () => {
    const s = src("lib/email.ts");
    const taglineCount = s.split(TAGLINE).length - 1;
    const copyrightCount = s.split("© ${new Date().getFullYear()}").length - 1;
    expect(taglineCount).toBeGreaterThan(0);
    // Every transactional footer (copyright line) is paired with the tagline.
    expect(taglineCount).toBe(copyrightCount);
  });

  it("monthly-report template includes the tagline", () => {
    expect(src("lib/email/templates/monthly-report.ts")).toContain(TAGLINE);
  });
});

describe("consumer renderEmail forward-compat (audit 2026-07-01 WORK-7)", () => {
  const s = src("src/workers/queue-consumer.ts");

  it("has a default branch that logs and returns an empty body (email_no_body skip, not DLQ)", () => {
    // The main worker deploys before the consumer, so a new email type can
    // reach an old consumer bundle. Falling off the switch used to return
    // undefined → destructure throw → retry → DLQ. The default must return an
    // empty body so the caller's email_no_body guard acks the message.
    expect(s).toContain('log.warn("email_unknown_type"');
    expect(s).toMatch(/email_unknown_type[\s\S]{0,400}?return \{ subject: "", html: "" \};/);
  });

  it("carries no stale scheduled-handler doc comment for the retired \"0 3 * * 1\" cron", () => {
    // The Monday 03:00 stale-item trigger was folded into the 09:00 dispatcher;
    // the doc comment must not resurrect it (doc-drift item from the audit).
    expect(s).not.toContain("0 3 * * 1");
  });
});

describe("consumer email shell quality", () => {
  const s = src("src/workers/queue-consumer.ts");

  it("has a branded Compound wordmark header", () => {
    expect(s).toMatch(/font-weight:800[^>]*color:#0E5A41">Compound</);
  });

  it("sends a plain-text alternative (not HTML-only)", () => {
    expect(s).toContain("text: htmlToText(html)");
  });

  it("uses the brand evergreen button color, not the legacy off-brand green", () => {
    expect(s).not.toContain("#085041");
  });

  it("sets one-click List-Unsubscribe headers for marketing mail", () => {
    expect(s).toContain('"List-Unsubscribe-Post": "List-Unsubscribe=One-Click"');
  });
});

describe("monthly-report renders cleanly", () => {
  // Complete, structurally-valid report (matches monthlyReportSchema).
  const report: MonthlyReport = {
    month: "2026-05",
    label: "May 2026",
    headline: "A solid month.",
    totalIncomeCents: 500000,
    totalSpentCents: 320000,
    totalSavedCents: 180000,
    safeToSpendCents: 120000,
    topCategories: [
      { name: "Groceries", spentCents: 60000, budgetedCents: 55000, deltaCents: 5000 },
      { name: "Dining", spentCents: 30000, budgetedCents: 40000, deltaCents: -10000 },
    ],
    biggestWin: { title: "7-day no-spend streak", narrative: "Nice work." },
    goalProgress: [
      { title: "Emergency fund", currentCents: 300000, targetCents: 1000000, percent: 30 },
    ],
    healthScore: 72,
    prevHealthScore: 68,
    coachInsight: "Dining came in under budget.",
    nextMonthPreview: "Two bills land early next month.",
    generatedAt: "2026-06-01T00:00:00.000Z",
    method: null,
    methodName: null,
    methodSummary: null,
    showBudgetComparison: true,
  };

  const html = renderMonthlyReportHtml({ report, firstName: "Sam", siteUrl: "https://makeitcompound.com", unsubToken: "tok123" });

  it("includes the tagline + an unsubscribe link", () => {
    expect(html).toContain(TAGLINE);
    expect(html).toContain("unsubscribe?") ;
  });

  it("leaves no unreplaced template tokens", () => {
    expect(html).not.toMatch(/\{\{\{?[A-Z_]/);
  });

  it("produces a non-empty plain-text version", () => {
    const text = renderMonthlyReportText(report, "Sam", "https://makeitcompound.com");
    expect(text.length).toBeGreaterThan(20);
  });
});
