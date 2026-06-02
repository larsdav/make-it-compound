import { getMonthBoundaries } from "@/lib/month-boundaries";

describe("getMonthBoundaries", () => {
  // Pin a concrete instant for deterministic assertions.
  // 2026-05-31T23:30:00Z — this is still May in UTC, but already June 1 in
  // UTC+1 and later offsets.
  const BOUNDARY_INSTANT = new Date("2026-05-31T23:30:00Z");

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(BOUNDARY_INSTANT);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("defaults to UTC when timezone is null", () => {
    const { monthStart, monthEnd, monthLabel } = getMonthBoundaries(null);
    expect(monthStart).toBe("2026-05-01");
    expect(monthEnd).toBe("2026-05-31");
    expect(monthLabel).toMatch(/May 2026/);
  });

  it("defaults to UTC when timezone is undefined", () => {
    const { monthStart, monthEnd } = getMonthBoundaries(undefined);
    expect(monthStart).toBe("2026-05-01");
    expect(monthEnd).toBe("2026-05-31");
  });

  it("returns June boundaries for a UTC+2 timezone at 23:30 UTC on May 31", () => {
    // UTC+2 → 01:30 June 1 locally
    const { monthStart, monthEnd, monthLabel } = getMonthBoundaries("Europe/Helsinki");
    expect(monthStart).toBe("2026-06-01");
    expect(monthEnd).toBe("2026-06-30");
    expect(monthLabel).toMatch(/June 2026/);
  });

  it("returns May boundaries for UTC-5 at 23:30 UTC on May 31 (still 18:30 local)", () => {
    // UTC-5 → 18:30 May 31 locally — still May
    const { monthStart, monthEnd } = getMonthBoundaries("America/New_York");
    expect(monthStart).toBe("2026-05-01");
    expect(monthEnd).toBe("2026-05-31");
  });

  it("handles February correctly (28 days in non-leap year)", () => {
    jest.setSystemTime(new Date("2026-02-15T12:00:00Z"));
    const { monthStart, monthEnd } = getMonthBoundaries("UTC");
    expect(monthStart).toBe("2026-02-01");
    expect(monthEnd).toBe("2026-02-28");
  });

  it("handles February correctly in a leap year (29 days)", () => {
    jest.setSystemTime(new Date("2024-02-15T12:00:00Z"));
    const { monthStart, monthEnd } = getMonthBoundaries("UTC");
    expect(monthStart).toBe("2024-02-01");
    expect(monthEnd).toBe("2024-02-29");
  });

  it("handles December correctly (31 days, year boundary)", () => {
    jest.setSystemTime(new Date("2026-12-15T12:00:00Z"));
    const { monthStart, monthEnd } = getMonthBoundaries("UTC");
    expect(monthStart).toBe("2026-12-01");
    expect(monthEnd).toBe("2026-12-31");
  });

  it("handles January correctly (month after December rollover)", () => {
    // UTC+12 on Dec 31 23:30 UTC = Jan 1 in Auckland
    jest.setSystemTime(new Date("2026-12-31T23:30:00Z"));
    const { monthStart, monthEnd, monthLabel } = getMonthBoundaries("Pacific/Auckland");
    expect(monthStart).toBe("2027-01-01");
    expect(monthEnd).toBe("2027-01-31");
    expect(monthLabel).toMatch(/January 2027/);
  });

  it("returns explicit UTC boundaries for 'UTC' string", () => {
    jest.setSystemTime(new Date("2026-03-10T08:00:00Z"));
    const { monthStart, monthEnd } = getMonthBoundaries("UTC");
    expect(monthStart).toBe("2026-03-01");
    expect(monthEnd).toBe("2026-03-31");
  });
});
