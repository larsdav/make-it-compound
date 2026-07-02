/**
 * formatCurrency is THE money formatter for both clients (web imports it via
 * `@/packages/shared/utils/currency`, mobile via `@compound/shared`) — the
 * four web `formatMoney` copies were consolidated onto it 2026-07-01. These
 * tests pin the behavior those call sites depend on, especially the
 * currency-code param and the malformed-code fallback (user-supplied invoice
 * currencies must degrade, never throw).
 */

import { formatCurrency, parseCurrency } from "../utils/currency";

describe("formatCurrency", () => {
  it("formats USD cents by default", () => {
    expect(formatCurrency(123456)).toBe("$1,234.56");
    expect(formatCurrency(-500)).toBe("-$5.00");
    expect(formatCurrency(0)).toBe("$0.00");
  });

  it("never renders negative zero", () => {
    expect(formatCurrency(-0)).toBe("$0.00");
  });

  it("supports compact whole-dollar rendering", () => {
    expect(formatCurrency(120000, { compact: true })).toBe("$1,200");
    expect(formatCurrency(120050, { compact: true })).toBe("$1,200.50");
  });

  it("prefixes + only on positive amounts when showSign is set", () => {
    expect(formatCurrency(500, { showSign: true })).toBe("+$5.00");
    expect(formatCurrency(-500, { showSign: true })).toBe("-$5.00");
    expect(formatCurrency(0, { showSign: true })).toBe("$0.00");
  });

  it("accepts an explicit ISO currency code (case-insensitive, like the coach invoice rows)", () => {
    expect(formatCurrency(123456, { currency: "EUR" })).toBe("€1,234.56");
    // coach_invoices stores lowercase 'usd' — Intl normalizes case.
    expect(formatCurrency(123456, { currency: "usd" })).toBe("$1,234.56");
  });

  it("falls back to a bare amount on a malformed currency code instead of throwing", () => {
    expect(formatCurrency(123456, { currency: "??" })).toBe("1234.56 ??");
  });
});

describe("parseCurrency", () => {
  it("parses formatted input to integer cents", () => {
    expect(parseCurrency("1,234.56")).toBe(123456);
    expect(parseCurrency("$5")).toBe(500);
    expect(parseCurrency("-2.50")).toBe(-250);
  });

  it("rejects garbage and >2 decimal places", () => {
    expect(parseCurrency("")).toBeNull();
    expect(parseCurrency("abc")).toBeNull();
    expect(parseCurrency("1.234")).toBeNull();
  });
});
