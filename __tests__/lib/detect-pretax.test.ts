import { detectPretaxFromInflows } from "@/lib/savings/detect-pretax";

describe("detectPretaxFromInflows", () => {
  test("empty signals → confidence none, zero buckets", () => {
    const r = detectPretaxFromInflows([]);
    expect(r.confidence).toBe("none");
    expect(r.four01kCents).toBe(0);
    expect(r.hsaCents).toBe(0);
  });

  test("maps 401k/403b inflows to the 401k bucket and sums them", () => {
    const r = detectPretaxFromInflows([
      { subtype: "401k", monthlyInflowCents: 600_00 },
      { subtype: "403b", monthlyInflowCents: 100_00 },
    ]);
    expect(r.four01kCents).toBe(700_00);
    expect(r.hsaCents).toBe(0);
    expect(r.confidence).toBe("detected");
    expect(r.notes.some((n) => /employer match/i.test(n))).toBe(true);
  });

  test("maps HSA inflows to the HSA bucket", () => {
    const r = detectPretaxFromInflows([{ subtype: "HSA", monthlyInflowCents: 200_00 }]);
    expect(r.hsaCents).toBe(200_00);
    expect(r.four01kCents).toBe(0);
    expect(r.confidence).toBe("detected");
  });

  test("excludes post-tax account types to avoid double-counting net flow", () => {
    const r = detectPretaxFromInflows([
      { subtype: "ira", monthlyInflowCents: 500_00 },
      { subtype: "roth", monthlyInflowCents: 500_00 },
      { subtype: "brokerage", monthlyInflowCents: 500_00 },
    ]);
    expect(r.four01kCents).toBe(0);
    expect(r.hsaCents).toBe(0);
    expect(r.confidence).toBe("none");
  });

  test("ignores unknown subtypes rather than mislabeling them", () => {
    const r = detectPretaxFromInflows([{ subtype: "mystery", monthlyInflowCents: 500_00 }]);
    expect(r.four01kCents).toBe(0);
    expect(r.hsaCents).toBe(0);
    expect(r.confidence).toBe("none");
  });

  test("zero / negative inflows are skipped", () => {
    const r = detectPretaxFromInflows([
      { subtype: "401k", monthlyInflowCents: 0 },
      { subtype: "hsa", monthlyInflowCents: -100 },
    ]);
    expect(r.confidence).toBe("none");
  });
});
