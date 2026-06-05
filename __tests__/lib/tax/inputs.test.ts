import {
  standardDeductionCents,
  saltCapCents,
  studentLoanInterestCap,
  medicalDeductibleCents,
  defaultTaxYear,
  availableTaxYears,
  FILING_STATUSES,
  FILING_STATUS_LABELS,
} from "@/lib/tax/inputs";

describe("standardDeductionCents", () => {
  it("returns null when filing status is null", () => {
    expect(standardDeductionCents(2025, null)).toBeNull();
  });

  it("returns 2025 single deduction", () => {
    expect(standardDeductionCents(2025, "single")).toBe(15_000_00);
  });

  it("returns 2025 MFJ deduction (double single)", () => {
    expect(standardDeductionCents(2025, "mfj")).toBe(30_000_00);
  });

  it("returns 2025 HOH deduction", () => {
    expect(standardDeductionCents(2025, "hoh")).toBe(22_500_00);
  });

  it("returns 2026 single deduction", () => {
    expect(standardDeductionCents(2026, "single")).toBe(16_100_00);
  });

  it("falls back to 2026 table for unknown year", () => {
    expect(standardDeductionCents(2099, "single")).toBe(16_100_00);
  });

  it("returns correct value for all filing statuses in 2024", () => {
    expect(standardDeductionCents(2024, "single")).toBe(14_600_00);
    expect(standardDeductionCents(2024, "mfj")).toBe(29_200_00);
    expect(standardDeductionCents(2024, "mfs")).toBe(14_600_00);
    expect(standardDeductionCents(2024, "hoh")).toBe(21_900_00);
    expect(standardDeductionCents(2024, "qss")).toBe(29_200_00);
  });
});

describe("saltCapCents", () => {
  it("returns $10,000 for single filers", () => {
    expect(saltCapCents("single")).toBe(10_000_00);
  });

  it("returns $10,000 for MFJ filers", () => {
    expect(saltCapCents("mfj")).toBe(10_000_00);
  });

  it("returns $5,000 for MFS filers (marriage penalty)", () => {
    expect(saltCapCents("mfs")).toBe(5_000_00);
  });

  it("returns $10,000 when filing status is null", () => {
    expect(saltCapCents(null)).toBe(10_000_00);
  });
});

describe("studentLoanInterestCap", () => {
  it("returns $2,500 for most filing statuses", () => {
    expect(studentLoanInterestCap("single")).toBe(2_500_00);
    expect(studentLoanInterestCap("mfj")).toBe(2_500_00);
    expect(studentLoanInterestCap("hoh")).toBe(2_500_00);
    expect(studentLoanInterestCap("qss")).toBe(2_500_00);
  });

  it("returns $0 for MFS (not deductible when filing separately)", () => {
    expect(studentLoanInterestCap("mfs")).toBe(0);
  });

  it("returns $2,500 when status is null", () => {
    expect(studentLoanInterestCap(null)).toBe(2_500_00);
  });
});

describe("medicalDeductibleCents", () => {
  it("returns zero deductible when AGI is null", () => {
    const result = medicalDeductibleCents(5_000_00, null);
    expect(result.floorCents).toBe(0);
    expect(result.deductibleCents).toBe(0);
  });

  it("returns zero deductible when AGI is zero", () => {
    const result = medicalDeductibleCents(5_000_00, 0);
    expect(result.floorCents).toBe(0);
    expect(result.deductibleCents).toBe(0);
  });

  it("computes 7.5% floor correctly", () => {
    // AGI = $100,000 → floor = $7,500
    const result = medicalDeductibleCents(0, 100_000_00);
    expect(result.floorCents).toBe(7_500_00);
    expect(result.deductibleCents).toBe(0);
  });

  it("deducts only the portion above the floor", () => {
    // AGI = $100,000 → floor = $7,500; medical = $10,000 → deductible = $2,500
    const result = medicalDeductibleCents(10_000_00, 100_000_00);
    expect(result.floorCents).toBe(7_500_00);
    expect(result.deductibleCents).toBe(2_500_00);
  });

  it("returns zero deductible when medical is below the floor", () => {
    // AGI = $100,000 → floor = $7,500; medical = $5,000 → deductible = $0
    const result = medicalDeductibleCents(5_000_00, 100_000_00);
    expect(result.deductibleCents).toBe(0);
  });

  it("handles large AGI without overflow", () => {
    // AGI = $1,000,000 → floor = $75,000
    const result = medicalDeductibleCents(100_000_00, 1_000_000_00);
    expect(result.floorCents).toBe(75_000_00);
    expect(result.deductibleCents).toBe(25_000_00);
  });
});

describe("defaultTaxYear", () => {
  it("returns prior year during January (filing season)", () => {
    // Jan 15 → filing prior year
    expect(defaultTaxYear(new Date("2025-01-15T12:00:00Z"))).toBe(2024);
  });

  it("returns prior year during March (still filing season)", () => {
    expect(defaultTaxYear(new Date("2025-03-01T12:00:00Z"))).toBe(2024);
  });

  it("returns prior year on April 15 (last day of filing season)", () => {
    expect(defaultTaxYear(new Date("2025-04-15T12:00:00Z"))).toBe(2024);
  });

  it("returns current year on April 16 (post filing season)", () => {
    expect(defaultTaxYear(new Date("2025-04-16T12:00:00Z"))).toBe(2025);
  });

  it("returns current year in July", () => {
    expect(defaultTaxYear(new Date("2025-07-01T12:00:00Z"))).toBe(2025);
  });

  it("returns current year in December", () => {
    expect(defaultTaxYear(new Date("2025-12-31T12:00:00Z"))).toBe(2025);
  });
});

describe("availableTaxYears", () => {
  it("returns 4 years in descending order", () => {
    const years = availableTaxYears(new Date("2025-06-01T12:00:00Z"));
    expect(years).toEqual([2025, 2024, 2023, 2022]);
  });

  it("most recent year is the current calendar year", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    const years = availableTaxYears(now);
    expect(years[0]).toBe(2026);
  });
});

describe("FILING_STATUSES and FILING_STATUS_LABELS", () => {
  it("contains all 5 filing statuses", () => {
    expect(FILING_STATUSES).toHaveLength(5);
    expect(FILING_STATUSES).toContain("single");
    expect(FILING_STATUSES).toContain("mfj");
    expect(FILING_STATUSES).toContain("mfs");
    expect(FILING_STATUSES).toContain("hoh");
    expect(FILING_STATUSES).toContain("qss");
  });

  it("has a label for every status", () => {
    for (const fs of FILING_STATUSES) {
      expect(FILING_STATUS_LABELS[fs]).toBeTruthy();
    }
  });
});
