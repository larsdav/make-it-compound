import {
  detectPretaxFromInflows,
  type RetirementInflowSignal,
} from "@/lib/savings/detect-pretax";

describe("detectPretaxFromInflows", () => {
  it("returns all-zero / confidence 'none' for empty signals", () => {
    const result = detectPretaxFromInflows([]);
    expect(result.four01kCents).toBe(0);
    expect(result.hsaCents).toBe(0);
    expect(result.confidence).toBe("none");
    expect(result.notes).toHaveLength(0);
  });

  it("detects a 401k contribution", () => {
    const signals: RetirementInflowSignal[] = [
      { subtype: "401k", monthlyInflowCents: 1_500_00 },
    ];
    const result = detectPretaxFromInflows(signals);
    expect(result.four01kCents).toBe(1_500_00);
    expect(result.hsaCents).toBe(0);
    expect(result.confidence).toBe("detected");
  });

  it("detects an HSA contribution", () => {
    const signals: RetirementInflowSignal[] = [
      { subtype: "hsa", monthlyInflowCents: 300_00 },
    ];
    const result = detectPretaxFromInflows(signals);
    expect(result.hsaCents).toBe(300_00);
    expect(result.four01kCents).toBe(0);
    expect(result.confidence).toBe("detected");
  });

  it("detects both 401k and HSA from multiple signals", () => {
    const signals: RetirementInflowSignal[] = [
      { subtype: "401k", monthlyInflowCents: 2_000_00 },
      { subtype: "hsa", monthlyInflowCents: 366_67 },
    ];
    const result = detectPretaxFromInflows(signals);
    expect(result.four01kCents).toBe(2_000_00);
    expect(result.hsaCents).toBe(366_67);
    expect(result.confidence).toBe("detected");
  });

  it("sums multiple 401k-type accounts together", () => {
    const signals: RetirementInflowSignal[] = [
      { subtype: "401k", monthlyInflowCents: 1_000_00 },
      { subtype: "403b", monthlyInflowCents: 500_00 },
    ];
    const result = detectPretaxFromInflows(signals);
    expect(result.four01kCents).toBe(1_500_00);
  });

  it("recognizes all 401k-equivalent subtypes", () => {
    const subtypes = ["401k", "401a", "403b", "403B", "457b", "tsp", "retirement", "pension"];
    for (const subtype of subtypes) {
      const result = detectPretaxFromInflows([{ subtype, monthlyInflowCents: 100_00 }]);
      expect(result.four01kCents).toBeGreaterThan(0);
      expect(result.confidence).toBe("detected");
    }
  });

  it("EXCLUDES post-tax account types (IRA, Roth, brokerage, 529)", () => {
    const excluded = ["ira", "roth", "roth 401k", "roth ira", "brokerage", "taxable", "529", "isa"];
    for (const subtype of excluded) {
      const result = detectPretaxFromInflows([{ subtype, monthlyInflowCents: 1_000_00 }]);
      expect(result.four01kCents).toBe(0);
      expect(result.hsaCents).toBe(0);
      expect(result.confidence).toBe("none");
    }
  });

  it("ignores signals with zero monthly inflow", () => {
    const result = detectPretaxFromInflows([
      { subtype: "401k", monthlyInflowCents: 0 },
    ]);
    expect(result.four01kCents).toBe(0);
    expect(result.confidence).toBe("none");
  });

  it("ignores signals with negative inflow (treats as zero)", () => {
    const result = detectPretaxFromInflows([
      { subtype: "401k", monthlyInflowCents: -500_00 },
    ]);
    expect(result.four01kCents).toBe(0);
    expect(result.confidence).toBe("none");
  });

  it("is case-insensitive for subtypes", () => {
    const result = detectPretaxFromInflows([
      { subtype: "401K", monthlyInflowCents: 1_000_00 },
    ]);
    expect(result.four01kCents).toBe(1_000_00);
  });

  it("trims whitespace from subtypes before matching", () => {
    const result = detectPretaxFromInflows([
      { subtype: "  401k  ", monthlyInflowCents: 1_000_00 },
    ]);
    expect(result.four01kCents).toBe(1_000_00);
  });

  it("silently ignores unknown subtypes", () => {
    const result = detectPretaxFromInflows([
      { subtype: "mystery_account", monthlyInflowCents: 1_000_00 },
    ]);
    expect(result.four01kCents).toBe(0);
    expect(result.hsaCents).toBe(0);
    expect(result.confidence).toBe("none");
  });

  it("rounds fractional cents", () => {
    const result = detectPretaxFromInflows([
      { subtype: "401k", monthlyInflowCents: 1_000.7 },
    ]);
    expect(result.four01kCents).toBe(1_001);
  });

  it("includes helpful notes when 401k is detected", () => {
    const result = detectPretaxFromInflows([{ subtype: "401k", monthlyInflowCents: 1_000_00 }]);
    expect(result.notes.some((n) => n.includes("retirement"))).toBe(true);
    // Employer match note should always be included when something is detected
    expect(result.notes.some((n) => n.toLowerCase().includes("match"))).toBe(true);
  });

  it("includes HSA note when HSA is detected", () => {
    const result = detectPretaxFromInflows([{ subtype: "hsa", monthlyInflowCents: 300_00 }]);
    expect(result.notes.some((n) => n.includes("HSA"))).toBe(true);
  });

  it("has no notes when confidence is 'none'", () => {
    const result = detectPretaxFromInflows([]);
    expect(result.notes).toHaveLength(0);
  });
});
