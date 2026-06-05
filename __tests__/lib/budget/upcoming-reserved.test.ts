import { computeUpcomingReserved } from "@/lib/budget/upcoming-reserved";

describe("computeUpcomingReserved", () => {
  const base = { fromIso: "2026-06-05", toIso: "2026-06-30" };

  it("sums recurring bills (already filtered to not-yet-charged by the producer)", () => {
    const r = computeUpcomingReserved({
      ...base,
      bills: [{ typicalCents: 120000, merchant: "Rent" }, { typicalCents: 4500, merchant: "Netflix" }],
      plannedEvents: [],
    });
    expect(r.billsCents).toBe(124500);
    expect(r.plannedCents).toBe(0);
    expect(r.totalCents).toBe(124500);
  });

  it("counts only EXPENSE planned events dated within [from, to]", () => {
    const r = computeUpcomingReserved({
      ...base,
      bills: [],
      plannedEvents: [
        { kind: "expense", amountCents: 30000, occursOn: "2026-06-15" }, // in window
        { kind: "income",  amountCents: 50000, occursOn: "2026-06-20" }, // income — ignored
        { kind: "expense", amountCents: 9999,  occursOn: "2026-06-02" }, // before today — likely landed, excluded
        { kind: "expense", amountCents: 8888,  occursOn: "2026-07-01" }, // next month — excluded
      ],
    });
    expect(r.plannedCents).toBe(30000);
    expect(r.totalCents).toBe(30000);
  });

  it("includes the boundary days (inclusive from/to)", () => {
    const r = computeUpcomingReserved({
      ...base,
      bills: [],
      plannedEvents: [
        { kind: "expense", amountCents: 100, occursOn: "2026-06-05" }, // == from
        { kind: "expense", amountCents: 200, occursOn: "2026-06-30" }, // == to
      ],
    });
    expect(r.plannedCents).toBe(300);
  });

  it("combines bills + planned and labels the biggest bills first (max 3)", () => {
    const r = computeUpcomingReserved({
      ...base,
      bills: [
        { typicalCents: 4500,   merchant: "Netflix" },
        { typicalCents: 120000, merchant: "Rent" },
        { typicalCents: 8000,   merchant: "Gym" },
        { typicalCents: 6000,   merchant: "Insurance" },
      ],
      plannedEvents: [{ kind: "expense", amountCents: 25000, occursOn: "2026-06-10" }],
    });
    expect(r.totalCents).toBe(4500 + 120000 + 8000 + 6000 + 25000);
    expect(r.labels).toEqual(["Rent", "Gym", "Insurance"]);
  });

  it("floors negative/garbage amounts at 0", () => {
    const r = computeUpcomingReserved({
      ...base,
      bills: [{ typicalCents: -500, merchant: "Weird" }],
      plannedEvents: [{ kind: "expense", amountCents: -100, occursOn: "2026-06-10" }],
    });
    expect(r.totalCents).toBe(0);
  });
});
