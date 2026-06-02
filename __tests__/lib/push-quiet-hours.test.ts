/**
 * Quiet-hours gate — timezone math + the urgent bypass.
 */

import {
  localHour,
  isQuietHours,
  shouldPushNow,
  isUrgentPushType,
} from "@/lib/push/quiet-hours";

// 2026-01-15 is winter, so America/New_York is EST (UTC-5).
const NIGHT_UTC = new Date("2026-01-15T04:00:00Z"); // 23:00 in NY
const NOON_UTC = new Date("2026-01-15T17:00:00Z");   // 12:00 in NY

describe("localHour", () => {
  it("converts a UTC instant to the zone's local hour", () => {
    expect(localHour("America/New_York", NIGHT_UTC)).toBe(23);
    expect(localHour("America/New_York", NOON_UTC)).toBe(12);
    // Tokyo (UTC+9) at the same NIGHT instant is 13:00 next day.
    expect(localHour("Asia/Tokyo", NIGHT_UTC)).toBe(13);
  });

  it("returns null for an unusable timezone", () => {
    expect(localHour("Not/AZone", NIGHT_UTC)).toBeNull();
    expect(localHour(null, NIGHT_UTC)).toBeNull();
  });
});

describe("isQuietHours", () => {
  it("is quiet at 23:00 local and awake at noon", () => {
    expect(isQuietHours("America/New_York", NIGHT_UTC)).toBe(true);
    expect(isQuietHours("America/New_York", NOON_UTC)).toBe(false);
  });

  it("fails open (not quiet) for an unknown timezone", () => {
    expect(isQuietHours(null, NIGHT_UTC)).toBe(false);
    expect(isQuietHours("Bogus/Zone", NIGHT_UTC)).toBe(false);
  });

  it("respects a same-day (non-wrapping) window", () => {
    // 09:00–17:00 window: noon is inside, 23:00 is outside.
    expect(isQuietHours("America/New_York", NOON_UTC, 9, 17)).toBe(true);
    expect(isQuietHours("America/New_York", NIGHT_UTC, 9, 17)).toBe(false);
  });
});

describe("shouldPushNow", () => {
  it("suppresses a non-urgent push during local night", () => {
    expect(shouldPushNow("system", "America/New_York", NIGHT_UTC)).toBe(false);
    expect(shouldPushNow("monthly_report", "America/New_York", NIGHT_UTC)).toBe(false);
  });

  it("always pushes urgent types, even at night", () => {
    expect(shouldPushNow("unusual_activity", "America/New_York", NIGHT_UTC)).toBe(true);
    expect(shouldPushNow("plaid_reauth_required", "America/New_York", NIGHT_UTC)).toBe(true);
  });

  it("pushes anything during the day", () => {
    expect(shouldPushNow("system", "America/New_York", NOON_UTC)).toBe(true);
  });
});

describe("isUrgentPushType", () => {
  it("classifies security + operability types as urgent", () => {
    expect(isUrgentPushType("unusual_activity")).toBe(true);
    expect(isUrgentPushType("subscription_payment_failed")).toBe(true);
    expect(isUrgentPushType("monthly_report")).toBe(false);
    expect(isUrgentPushType("system")).toBe(false);
  });
});
