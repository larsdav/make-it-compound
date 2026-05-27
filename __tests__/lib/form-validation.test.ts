/**
 * Tests for lib/validation.ts — shared form-field validators.
 *
 * Regression coverage for the noFuture/noPast date bug: previously
 * validateDate parsed the input as local-noon while comparing against
 * local-midnight, so today's date was rejected with noFuture=true.
 */

import {
  validateDate,
  validateDateRange,
  validateAmount,
  validateApr,
  validateEmail,
  validateMask,
  validateHouseholdSize,
} from "@/lib/form-validation";

function todayISO(): string {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  const y = t.getFullYear();
  const m = String(t.getMonth() + 1).padStart(2, "0");
  const d = String(t.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function offsetISO(days: number): string {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  t.setDate(t.getDate() + days);
  const y = t.getFullYear();
  const m = String(t.getMonth() + 1).padStart(2, "0");
  const d = String(t.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

describe("validateDate", () => {
  it("accepts today's date when noFuture is true (regression: was rejecting today)", () => {
    expect(validateDate(todayISO(), "Date", { noFuture: true })).toBeNull();
  });

  it("accepts today's date when noPast is true", () => {
    expect(validateDate(todayISO(), "Date", { noPast: true })).toBeNull();
  });

  it("rejects tomorrow when noFuture is true", () => {
    expect(validateDate(offsetISO(1), "Date", { noFuture: true })).toMatch(/future/);
  });

  it("rejects yesterday when noPast is true", () => {
    expect(validateDate(offsetISO(-1), "Date", { noPast: true })).toMatch(/past/);
  });

  it("rejects empty when required", () => {
    expect(validateDate("", "Date")).toMatch(/required/);
  });

  it("accepts empty when not required", () => {
    expect(validateDate("", "Date", { required: false })).toBeNull();
  });

  it("rejects malformed date strings", () => {
    expect(validateDate("not-a-date", "Date")).toMatch(/valid date/);
  });

  it("rejects years outside 1900–2200", () => {
    expect(validateDate("1899-12-31", "Date")).toMatch(/valid range/);
    expect(validateDate("2201-01-01", "Date")).toMatch(/valid range/);
  });

  it("accepts a clearly past date with no flags", () => {
    expect(validateDate("2020-01-15", "Date")).toBeNull();
  });
});

describe("validateDateRange", () => {
  it("returns null when from <= to", () => {
    expect(validateDateRange("2024-01-01", "2024-12-31")).toBeNull();
  });

  it("rejects when from > to", () => {
    expect(validateDateRange("2024-12-31", "2024-01-01")).toMatch(/before/);
  });

  it("returns null when either side is empty (per-field errors handle it)", () => {
    expect(validateDateRange("", "2024-01-01")).toBeNull();
    expect(validateDateRange("2024-01-01", "")).toBeNull();
  });

  it("accepts equal from/to", () => {
    expect(validateDateRange("2024-06-15", "2024-06-15")).toBeNull();
  });
});

describe("validateAmount", () => {
  it("accepts plain dollar values", () => {
    expect(validateAmount("100", "Amount")).toBeNull();
    expect(validateAmount("100.50", "Amount")).toBeNull();
  });

  it("rejects empty when required", () => {
    expect(validateAmount("", "Amount")).toMatch(/required/);
  });

  it("rejects negative when allowNegative=false (default)", () => {
    expect(validateAmount("-1", "Amount")).toMatch(/negative/);
  });

  it("accepts negative when allowNegative=true", () => {
    expect(validateAmount("-50", "Amount", { allowNegative: true })).toBeNull();
  });

  it("rejects zero when allowZero=false", () => {
    expect(validateAmount("0", "Amount", { allowZero: false })).toMatch(/greater than/);
  });

  it("rejects more than 2 decimal places", () => {
    expect(validateAmount("1.234", "Amount")).toMatch(/2 decimal/);
  });

  it("rejects values over the cap", () => {
    expect(validateAmount("1000000000", "Amount")).toMatch(/maximum/);
  });
});

describe("validateApr", () => {
  it("accepts valid percentages", () => {
    expect(validateApr("5.25")).toBeNull();
    expect(validateApr("0")).toBeNull();
    expect(validateApr("100")).toBeNull();
  });

  it("returns null for empty (optional)", () => {
    expect(validateApr("")).toBeNull();
  });

  it("rejects negative", () => {
    expect(validateApr("-1")).toMatch(/negative/);
  });

  it("rejects over 100", () => {
    expect(validateApr("101")).toMatch(/100/);
  });

  it("rejects more than 2 decimals", () => {
    expect(validateApr("5.125")).toMatch(/2 decimal/);
  });
});

describe("validateEmail", () => {
  it("accepts a normal email", () => {
    expect(validateEmail("a@b.co")).toBeNull();
  });

  it("rejects empty", () => {
    expect(validateEmail("")).toMatch(/required/);
  });

  it("rejects malformed", () => {
    expect(validateEmail("not-an-email")).toMatch(/valid email/);
    expect(validateEmail("a@b")).toMatch(/valid email/);
  });
});

describe("validateMask", () => {
  it("accepts exactly 4 digits", () => {
    expect(validateMask("1234")).toBeNull();
  });

  it("returns null for empty (optional)", () => {
    expect(validateMask("")).toBeNull();
  });

  it("rejects non-4-digit", () => {
    expect(validateMask("12")).toMatch(/4/);
    expect(validateMask("12345")).toMatch(/4/);
    expect(validateMask("abcd")).toMatch(/4/);
  });
});

describe("validateHouseholdSize", () => {
  it("accepts integers 1–20", () => {
    expect(validateHouseholdSize("1")).toBeNull();
    expect(validateHouseholdSize("4")).toBeNull();
    expect(validateHouseholdSize("20")).toBeNull();
  });

  it("returns null for empty (optional)", () => {
    expect(validateHouseholdSize("")).toBeNull();
  });

  it("rejects 0 or negative", () => {
    expect(validateHouseholdSize("0")).toMatch(/at least 1/);
  });

  it("rejects > 20", () => {
    expect(validateHouseholdSize("21")).toMatch(/20/);
  });

  it("rejects non-integers", () => {
    expect(validateHouseholdSize("4.5")).toMatch(/whole/);
  });
});
