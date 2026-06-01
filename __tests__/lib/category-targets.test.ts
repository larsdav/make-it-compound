/**
 * Sinking-fund target math — progress, status, and suggested monthly set-aside.
 */

import { computeTargetProgress } from "@/lib/category-targets";

const TODAY = new Date("2026-06-01T12:00:00Z");

describe("computeTargetProgress", () => {
  it("suggests an even monthly split toward a future deadline", () => {
    const p = computeTargetProgress(120_000, 0, "2026-12-01", TODAY);
    expect(p.status).toBe("on_track");
    expect(p.monthsLeft).toBe(6);                  // Jun→Dec
    expect(p.suggestedMonthlyCents).toBe(20_000);  // 1200 / 6
    expect(p.remainingCents).toBe(120_000);
    expect(p.pctComplete).toBe(0);
  });

  it("accounts for money already saved (rollover carry)", () => {
    const p = computeTargetProgress(120_000, 60_000, "2026-12-01", TODAY);
    expect(p.pctComplete).toBe(50);
    expect(p.remainingCents).toBe(60_000);
    expect(p.suggestedMonthlyCents).toBe(10_000);  // 600 remaining / 6
  });

  it("marks a met goal as reached with no suggestion", () => {
    const p = computeTargetProgress(120_000, 120_000, "2026-12-01", TODAY);
    expect(p.status).toBe("reached");
    expect(p.pctComplete).toBe(100);
    expect(p.suggestedMonthlyCents).toBeNull();
  });

  it("treats a past deadline as overdue (no suggestion)", () => {
    const p = computeTargetProgress(120_000, 40_000, "2026-01-01", TODAY);
    expect(p.status).toBe("overdue");
    expect(p.suggestedMonthlyCents).toBeNull();
  });

  it("tracks progress with no deadline but gives no monthly suggestion", () => {
    const p = computeTargetProgress(100_000, 25_000, null, TODAY);
    expect(p.status).toBe("no_date");
    expect(p.pctComplete).toBe(25);
    expect(p.monthsLeft).toBeNull();
    expect(p.suggestedMonthlyCents).toBeNull();
  });

  it("floors months-left at 1 for a deadline this month", () => {
    const p = computeTargetProgress(50_000, 0, "2026-06-20", TODAY);
    expect(p.monthsLeft).toBe(1);
    expect(p.suggestedMonthlyCents).toBe(50_000);
  });
});
