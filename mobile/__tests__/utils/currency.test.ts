/**
 * Shared currency utils — the whole API speaks integer CENTS, so
 * formatCurrency takes cents (not float dollars) and parseCurrency returns
 * cents or null (not 0) for unparseable input.
 */

import { describe, expect, it } from "vitest";
import { formatCurrency, parseCurrency } from "@compound/shared";

describe("formatCurrency", () => {
  it("formats positive cents with $ prefix and comma separator", () => {
    expect(formatCurrency(123456)).toBe("$1,234.56");
  });

  it("formats negative cents with leading minus", () => {
    expect(formatCurrency(-4500)).toBe("-$45.00");
  });

  it("formats zero correctly", () => {
    expect(formatCurrency(0)).toBe("$0.00");
  });

  it("drops .00 on whole dollars in compact mode only", () => {
    expect(formatCurrency(500000, { compact: true })).toBe("$5,000");
    expect(formatCurrency(500050, { compact: true })).toBe("$5,000.50");
  });

  it("shows a leading + only when asked and positive", () => {
    expect(formatCurrency(100, { showSign: true })).toBe("+$1.00");
    expect(formatCurrency(-100, { showSign: true })).toBe("-$1.00");
  });
});

describe("parseCurrency", () => {
  it("parses formatted currency text into cents", () => {
    expect(parseCurrency("$1,234.56")).toBe(123456);
    expect(parseCurrency("1234.56")).toBe(123456);
  });

  it("parses bare dollars", () => {
    expect(parseCurrency("$5")).toBe(500);
  });

  it("returns null for empty input (no value ≠ zero)", () => {
    expect(parseCurrency("")).toBeNull();
  });

  it("rejects more than two decimal places instead of rounding", () => {
    expect(parseCurrency("1.234")).toBeNull();
  });

  it("parses negatives", () => {
    expect(parseCurrency("-12.50")).toBe(-1250);
  });
});
