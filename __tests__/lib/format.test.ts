import {
  fmtCents,
  fmtCentsRound,
  fmtCentsShort,
  fmtDelta,
  fmtPct,
  fmtDateShort,
  fmtRelativeTime,
} from "@/lib/format";

describe("fmtCents", () => {
  it("formats positive cents as dollars with two decimal places", () => {
    expect(fmtCents(1000)).toBe("$10.00");
  });

  it("formats zero", () => {
    expect(fmtCents(0)).toBe("$0.00");
  });

  it("formats negative cents", () => {
    expect(fmtCents(-500)).toBe("-$5.00");
  });

  it("formats odd cents correctly", () => {
    expect(fmtCents(1099)).toBe("$10.99");
  });

  it("formats large amounts", () => {
    expect(fmtCents(1_000_000_00)).toBe("$1,000,000.00");
  });
});

describe("fmtCentsRound", () => {
  it("rounds to whole dollars — no cents shown", () => {
    expect(fmtCentsRound(1050)).toBe("$11");
  });

  it("formats zero as $0", () => {
    expect(fmtCentsRound(0)).toBe("$0");
  });

  it("rounds down", () => {
    expect(fmtCentsRound(1049)).toBe("$10");
  });

  it("formats negative correctly", () => {
    expect(fmtCentsRound(-500)).toBe("-$5");
  });

  it("includes comma separators on large amounts", () => {
    expect(fmtCentsRound(100_000_00)).toBe("$100,000");
  });
});

describe("fmtCentsShort", () => {
  it("uses M suffix for amounts >= $1,000,000", () => {
    // 100_000_000 cents = $1,000,000 — threshold is 100_000_000 cents
    expect(fmtCentsShort(100_000_000)).toBe("$1.0M");
  });

  it("uses M for very large amounts", () => {
    expect(fmtCentsShort(500_000_000)).toBe("$5.0M");
  });

  it("uses K suffix for amounts >= $10,000 but < $1M", () => {
    // 1_000_000 cents = $10,000 (the K threshold is 1_000_000 cents)
    expect(fmtCentsShort(1_000_000)).toBe("$10K");
  });

  it("uses K for mid-range thousands", () => {
    expect(fmtCentsShort(5_000_000)).toBe("$50K");
  });

  it("falls back to dollar format for small amounts", () => {
    expect(fmtCentsShort(999_99)).toBe("$1,000");
  });

  it("handles zero", () => {
    expect(fmtCentsShort(0)).toBe("$0");
  });

  it("handles negative M amounts", () => {
    expect(fmtCentsShort(-200_000_000)).toBe("-$2.0M");
  });

  it("handles negative small amounts", () => {
    expect(fmtCentsShort(-500)).toBe("-$5");
  });
});

describe("fmtDelta", () => {
  it("prefixes positive amounts with +", () => {
    expect(fmtDelta(1000)).toBe("+$10.00");
  });

  it("prefixes negative amounts with − (minus sign)", () => {
    // Uses the Unicode minus sign −, not a hyphen
    expect(fmtDelta(-1000)).toContain("$10.00");
    expect(fmtDelta(-1000).startsWith("−")).toBe(true);
  });

  it("uses no prefix for zero", () => {
    expect(fmtDelta(0)).toBe("$0.00");
  });

  it("shows absolute value for negative amounts", () => {
    expect(fmtDelta(-2500)).toBe("−$25.00");
  });
});

describe("fmtPct", () => {
  it("formats positive percentage with + prefix", () => {
    expect(fmtPct(5.3)).toBe("+5.3%");
  });

  it("formats negative percentage with − prefix", () => {
    expect(fmtPct(-2.1)).toBe("−2.1%");
  });

  it("formats zero with no prefix", () => {
    expect(fmtPct(0)).toBe("0.0%");
  });

  it("respects custom digit precision", () => {
    expect(fmtPct(10.123, 2)).toBe("+10.12%");
  });

  it("defaults to 1 decimal place", () => {
    expect(fmtPct(7)).toBe("+7.0%");
  });

  it("uses absolute value for display (sign is separate)", () => {
    expect(fmtPct(-50)).toBe("−50.0%");
  });
});

describe("fmtDateShort", () => {
  it("formats an ISO date as 'Mon DD'", () => {
    // Use a fixed date string to avoid TZ ambiguity — the function adds T12:00:00
    const result = fmtDateShort("2025-03-15");
    expect(result).toBe("Mar 15");
  });

  it("formats January 1", () => {
    expect(fmtDateShort("2025-01-01")).toBe("Jan 1");
  });

  it("formats December 31", () => {
    expect(fmtDateShort("2025-12-31")).toBe("Dec 31");
  });

  it("drops the year", () => {
    const result = fmtDateShort("2025-06-05");
    expect(result).not.toContain("2025");
  });
});

describe("fmtRelativeTime", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2025-06-05T12:00:00Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("returns 'never' for null", () => {
    expect(fmtRelativeTime(null)).toBe("never");
  });

  it("returns 'never' for undefined", () => {
    expect(fmtRelativeTime(undefined)).toBe("never");
  });

  it("returns 'just now' for less than 60 seconds ago", () => {
    const iso = new Date(Date.now() - 30_000).toISOString();
    expect(fmtRelativeTime(iso)).toBe("just now");
  });

  it("returns minutes ago for 1-59 minutes", () => {
    const iso = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(fmtRelativeTime(iso)).toBe("5m ago");
  });

  it("returns hours ago for 1-23 hours", () => {
    const iso = new Date(Date.now() - 3 * 3_600_000).toISOString();
    expect(fmtRelativeTime(iso)).toBe("3h ago");
  });

  it("returns days ago for 1-6 days", () => {
    const iso = new Date(Date.now() - 2 * 86_400_000).toISOString();
    expect(fmtRelativeTime(iso)).toBe("2d ago");
  });

  it("returns formatted date for 7+ days ago", () => {
    const iso = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const result = fmtRelativeTime(iso);
    // Should be a calendar date, not "Xd ago"
    expect(result).not.toMatch(/\d+d ago/);
    expect(result).toMatch(/[A-Z][a-z]+\s\d+/);
  });
});
