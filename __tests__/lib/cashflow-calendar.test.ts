/**
 * Cashflow calendar day-builder — placement + running balance + low flags.
 */

import {
  buildCashflowCalendar,
  type CashflowCalendarInput,
} from "@/lib/cashflow-calendar";

function baseInput(over: Partial<CashflowCalendarInput> = {}): CashflowCalendarInput {
  return {
    today: new Date("2026-06-01T12:00:00Z"),
    horizonDays: 35,
    startBalanceCents: 100_000, // $1,000
    bills: [],
    income: [],
    planned: [],
    dailyDiscretionaryCents: 0,
    lowBalanceCents: 20_000,
    ...over,
  };
}

describe("buildCashflowCalendar", () => {
  it("produces a contiguous horizon starting today", () => {
    const days = buildCashflowCalendar(baseInput());
    expect(days).toHaveLength(35);
    expect(days[0]!.iso).toBe("2026-06-01");
    expect(days[0]!.isToday).toBe(true);
    expect(days[34]!.iso).toBe("2026-07-05");
  });

  it("places a monthly bill on its day-of-month and debits the balance", () => {
    const days = buildCashflowCalendar(
      baseInput({
        bills: [{
          merchant: "Rent", icon: "🏠", color: "#000",
          typicalDay: 3, frequencyMonths: 1, anchorMonth: "2026-05",
          typicalCents: 150_000, expectedCents: null, seenThisMonth: false,
        }],
      }),
    );
    const jun3 = days.find((d) => d.iso === "2026-06-03")!;
    expect(jun3.events).toHaveLength(1);
    expect(jun3.events[0]).toMatchObject({ type: "bill", label: "Rent", cents: 150_000 });
    // $1,000 − $1,500 = −$500, and below the $200 low threshold.
    expect(jun3.balanceCents).toBe(-50_000);
    expect(jun3.low).toBe(true);
  });

  it("credits monthly income on its day and clears the low flag", () => {
    const days = buildCashflowCalendar(
      baseInput({
        bills: [{
          merchant: "Rent", icon: null, color: null,
          typicalDay: 3, frequencyMonths: 1, anchorMonth: "2026-05",
          typicalCents: 150_000, expectedCents: null, seenThisMonth: false,
        }],
        income: [{
          source: "Paycheck", icon: null, color: null,
          typicalDay: 5, frequencyMonths: 1, anchorMonth: "2026-05",
          typicalCents: 300_000, seenThisMonth: false,
          frequencyDays: null, lastDate: null,
        }],
      }),
    );
    const jun3 = days.find((d) => d.iso === "2026-06-03")!;
    const jun5 = days.find((d) => d.iso === "2026-06-05")!;
    expect(jun3.low).toBe(true);                 // tight before payday
    expect(jun5.events[0]).toMatchObject({ type: "income", cents: 300_000 });
    expect(jun5.balanceCents).toBe(250_000);     // −500 + 3000 = 2500
    expect(jun5.low).toBe(false);
  });

  it("steps biweekly income forward from the last paycheck", () => {
    const days = buildCashflowCalendar(
      baseInput({
        income: [{
          source: "Biweekly", icon: null, color: null,
          typicalDay: 1, frequencyMonths: 1, anchorMonth: "2026-05",
          typicalCents: 100_000, seenThisMonth: true,
          frequencyDays: 14, lastDate: "2026-05-29",
        }],
      }),
    );
    // 2026-05-29 + 14d = 06-12, + 14d = 06-26.
    expect(days.find((d) => d.iso === "2026-06-12")!.events).toHaveLength(1);
    expect(days.find((d) => d.iso === "2026-06-26")!.events).toHaveLength(1);
    expect(days.find((d) => d.iso === "2026-06-13")!.events).toHaveLength(0);
  });

  it("skips a current-month bill already seen, but keeps next month's", () => {
    const days = buildCashflowCalendar(
      baseInput({
        bills: [{
          merchant: "Netflix", icon: null, color: null,
          typicalDay: 4, frequencyMonths: 1, anchorMonth: "2026-05",
          typicalCents: 1_599, expectedCents: null, seenThisMonth: true,
        }],
      }),
    );
    expect(days.find((d) => d.iso === "2026-06-04")!.events).toHaveLength(0); // seen
    expect(days.find((d) => d.iso === "2026-07-04")!.events).toHaveLength(1); // next month
  });

  it("drains a flat daily discretionary slice", () => {
    const days = buildCashflowCalendar(baseInput({ dailyDiscretionaryCents: 1_000 }));
    expect(days[0]!.balanceCents).toBe(99_000);
    expect(days[1]!.balanceCents).toBe(98_000);
  });

  it("places planned one-offs on their date", () => {
    const days = buildCashflowCalendar(
      baseInput({ planned: [{ kind: "expense", label: "Vet", amountCents: 40_000, occursOn: "2026-06-10" }] }),
    );
    const d = days.find((x) => x.iso === "2026-06-10")!;
    expect(d.events[0]).toMatchObject({ type: "planned_expense", label: "Vet", cents: 40_000 });
    expect(d.balanceCents).toBe(60_000);
  });
});
