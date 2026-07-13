import { computeMonthPace } from "@/lib/budget/month-pace";

describe("computeMonthPace", () => {
  test("mid-month over pace (the July-13 founder case)", () => {
    // Day 13 of 31, $3,324 spent of a $4,594 plan.
    const p = computeMonthPace({
      spentCents: 332_354, planCents: 459_373, planNoun: "available to spend",
      daysElapsed: 13, daysInMonth: 31,
    });
    expect(p.pacePlanCents).toBe(192_640);           // 459373 × 13/31
    expect(p.paceDeltaCents).toBe(139_714);          // over pace
    expect(p.remainingCents).toBe(127_019);
    expect(p.daysLeft).toBe(19);
    expect(p.perDayToStayOnPlanCents).toBe(6_685);   // 127019 / 19
    expect(p.monthElapsedPct).toBe(42);
    expect(p.planUsedPct).toBe(72);
    expect(p.planNoun).toBe("available to spend");
  });

  test("under pace stays positive and per-day never goes negative when plan exhausted", () => {
    const under = computeMonthPace({ spentCents: 50_000, planCents: 310_000, daysElapsed: 10, daysInMonth: 31 });
    expect(under.paceDeltaCents).toBe(-50_000); // 100000 pace − 50000 spent
    const blown = computeMonthPace({ spentCents: 400_000, planCents: 310_000, daysElapsed: 10, daysInMonth: 31 });
    expect(blown.remainingCents).toBe(-90_000);
    expect(blown.perDayToStayOnPlanCents).toBe(0);   // floored — never a negative allowance
    expect(blown.planUsedPct).toBe(129);
  });

  test("no plan → pace fields null, calendar fields still real", () => {
    const p = computeMonthPace({ spentCents: 123_400, planCents: 0, daysElapsed: 5, daysInMonth: 30 });
    expect(p.pacePlanCents).toBeNull();
    expect(p.paceDeltaCents).toBeNull();
    expect(p.remainingCents).toBeNull();
    expect(p.perDayToStayOnPlanCents).toBeNull();
    expect(p.planUsedPct).toBeNull();
    expect(p.monthElapsedPct).toBe(17);
    expect(p.daysLeft).toBe(26);
  });

  test("clamps degenerate day inputs", () => {
    const p = computeMonthPace({ spentCents: 0, planCents: 100, daysElapsed: 45, daysInMonth: 31 });
    expect(p.daysElapsed).toBe(31);
    expect(p.daysLeft).toBe(1); // last day still shows a full-day allowance
  });
});
