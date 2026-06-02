import { formatCurrency, formatCurrencyShort, formatDate, formatRelativeTime } from "@/util/format";

describe("formatCurrency", () => {
  it("formats positive cents to $X.YY", () => {
    expect(formatCurrency(123_45)).toBe("$123.45");
  });
  it("preserves the negative sign for refunds / overdrafts", () => {
    expect(formatCurrency(-50_00)).toBe("-$50.00");
  });
  it("pads single-digit cents", () => {
    expect(formatCurrency(1_05)).toBe("$1.05");
  });
  it("handles zero", () => {
    expect(formatCurrency(0)).toBe("$0.00");
  });
});

describe("formatCurrencyShort", () => {
  it("shortens millions to $X.YM", () => {
    expect(formatCurrencyShort(1_500_000_00)).toBe("$1.5M");
  });
  it("shortens thousands to $X.Yk", () => {
    expect(formatCurrencyShort(12_345_00)).toBe("$12.3k");
  });
  it("falls back to the full format under $1k", () => {
    expect(formatCurrencyShort(950_00)).toBe("$950.00");
  });
  it("handles negative millions with the leading sign", () => {
    expect(formatCurrencyShort(-2_000_000_00)).toBe("-$2.0M");
  });
});

describe("formatDate", () => {
  it("formats current-year dates without the year", () => {
    const thisYear = new Date().getFullYear();
    const out = formatDate(`${thisYear}-05-20`);
    expect(out).toMatch(/May 20/);
    expect(out).not.toMatch(String(thisYear));
  });
  it("appends the year for past years", () => {
    expect(formatDate("2020-01-15")).toMatch(/2020/);
  });
  it("accepts a full ISO timestamp and uses just the date portion", () => {
    const thisYear = new Date().getFullYear();
    expect(formatDate(`${thisYear}-12-31T10:00:00Z`)).toMatch(/Dec 31/);
  });
});

describe("formatRelativeTime", () => {
  it("returns 'just now' for under a minute", () => {
    const iso = new Date(Date.now() - 5_000).toISOString();
    expect(formatRelativeTime(iso)).toBe("just now");
  });
  it("returns minutes for under an hour", () => {
    const iso = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(formatRelativeTime(iso)).toBe("5m ago");
  });
  it("returns hours for under a day", () => {
    const iso = new Date(Date.now() - 3 * 3_600_000).toISOString();
    expect(formatRelativeTime(iso)).toBe("3h ago");
  });
  it("returns days for under a week", () => {
    const iso = new Date(Date.now() - 2 * 86_400_000).toISOString();
    expect(formatRelativeTime(iso)).toBe("2d ago");
  });
  it("falls back to a formatted date past a week", () => {
    const iso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    expect(formatRelativeTime(iso)).toMatch(/[A-Z][a-z]+ \d+/);
  });
});
