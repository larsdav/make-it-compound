import { formatCurrency, parseCurrency } from "../currency";

describe("formatCurrency", () => {
  it("formats cents as USD with grouping", () => {
    expect(formatCurrency(123456)).toBe("$1,234.56");
    expect(formatCurrency(0)).toBe("$0.00");
    expect(formatCurrency(5)).toBe("$0.05");
  });

  it("formats negative amounts", () => {
    expect(formatCurrency(-500)).toBe("-$5.00");
  });

  it("formats negative zero as plain $0.00 (negated zero-amount rows)", () => {
    expect(formatCurrency(-0)).toBe("$0.00");
  });

  it("adds a + sign only on positive amounts when showSign is set", () => {
    expect(formatCurrency(500, { showSign: true })).toBe("+$5.00");
    expect(formatCurrency(-500, { showSign: true })).toBe("-$5.00");
    expect(formatCurrency(0, { showSign: true })).toBe("$0.00");
  });

  it("drops trailing .00 in compact mode only for whole dollars", () => {
    expect(formatCurrency(500000, { compact: true })).toBe("$5,000");
    expect(formatCurrency(500050, { compact: true })).toBe("$5,000.50");
  });
});

describe("parseCurrency", () => {
  it("parses plain and formatted input to cents", () => {
    expect(parseCurrency("1234.56")).toBe(123456);
    expect(parseCurrency("$1,234.56")).toBe(123456);
    expect(parseCurrency("5")).toBe(500);
    expect(parseCurrency("0.5")).toBe(50);
    expect(parseCurrency(".5")).toBe(50);
  });

  it("parses negatives", () => {
    expect(parseCurrency("-12.34")).toBe(-1234);
  });

  it("rejects empty and malformed input", () => {
    expect(parseCurrency("")).toBeNull();
    expect(parseCurrency("-")).toBeNull();
    expect(parseCurrency(".")).toBeNull();
    expect(parseCurrency("abc")).toBeNull();
    expect(parseCurrency("1.2.3")).toBeNull();
  });

  it("rejects more than two decimal places instead of rounding", () => {
    expect(parseCurrency("1.234")).toBeNull();
  });
});
