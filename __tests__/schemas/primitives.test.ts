/**
 * Tests for schemas/primitives.ts — the reusable Zod building blocks.
 */

import {
  uuid,
  optionalUuid,
  shortText,
  mediumText,
  longText,
  email,
  isoDate,
  isoMonth,
  monthStartDate,
  moneyCents,
  positiveMoneyCents,
  moneyString,
  aprString,
  householdSize,
  dollarsToCents,
  aprToBasisPoints,
} from "@/schemas/primitives";

describe("uuid", () => {
  it("accepts a valid UUID v4", () => {
    expect(uuid.safeParse("550e8400-e29b-41d4-a716-446655440000").success).toBe(true);
  });

  it("rejects a non-UUID string", () => {
    expect(uuid.safeParse("not-a-uuid").success).toBe(false);
    expect(uuid.safeParse("").success).toBe(false);
  });
});

describe("optionalUuid", () => {
  it("converts empty string to null", () => {
    const r = optionalUuid.parse("");
    expect(r).toBeNull();
  });

  it("accepts a valid UUID", () => {
    const u = "550e8400-e29b-41d4-a716-446655440000";
    expect(optionalUuid.parse(u)).toBe(u);
  });

  it("rejects a non-UUID, non-empty string", () => {
    expect(optionalUuid.safeParse("bad").success).toBe(false);
  });
});

describe("string length limits", () => {
  it("shortText rejects strings over 100 chars", () => {
    expect(shortText.safeParse("a".repeat(101)).success).toBe(false);
    expect(shortText.safeParse("a".repeat(100)).success).toBe(true);
  });

  it("shortText rejects empty after trim", () => {
    expect(shortText.safeParse("   ").success).toBe(false);
  });

  it("mediumText caps at 200", () => {
    expect(mediumText.safeParse("a".repeat(201)).success).toBe(false);
    expect(mediumText.safeParse("a".repeat(200)).success).toBe(true);
  });

  it("longText caps at 500 and allows empty", () => {
    expect(longText.safeParse("").success).toBe(true);
    expect(longText.safeParse("a".repeat(501)).success).toBe(false);
  });
});

describe("email", () => {
  it("lowercases and trims", () => {
    expect(email.parse("  USER@Example.COM  ")).toBe("user@example.com");
  });

  it("rejects malformed addresses", () => {
    expect(email.safeParse("not-an-email").success).toBe(false);
    expect(email.safeParse("a@b").success).toBe(false);
  });

  it("rejects emails over 254 chars", () => {
    expect(email.safeParse(`${"a".repeat(250)}@b.co`).success).toBe(false);
  });
});

describe("isoDate", () => {
  it("accepts YYYY-MM-DD", () => {
    expect(isoDate.safeParse("2026-05-17").success).toBe(true);
  });

  it("rejects malformed dates", () => {
    expect(isoDate.safeParse("17/05/2026").success).toBe(false);
    expect(isoDate.safeParse("2026-13-01").success).toBe(false);
    expect(isoDate.safeParse("2026-02-30").success).toBe(false);
  });
});

describe("isoMonth", () => {
  it("accepts YYYY-MM", () => {
    expect(isoMonth.safeParse("2026-05").success).toBe(true);
  });

  it("rejects other formats", () => {
    expect(isoMonth.safeParse("2026-5").success).toBe(false);
    expect(isoMonth.safeParse("2026-05-01").success).toBe(false);
  });
});

describe("monthStartDate", () => {
  it("requires day 01", () => {
    expect(monthStartDate.safeParse("2026-05-01").success).toBe(true);
    expect(monthStartDate.safeParse("2026-05-02").success).toBe(false);
  });
});

describe("moneyCents", () => {
  it("requires integers", () => {
    expect(moneyCents.safeParse(123.45).success).toBe(false);
    expect(moneyCents.safeParse(12345).success).toBe(true);
  });

  it("allows negative cents for credit balances", () => {
    expect(moneyCents.safeParse(-50000).success).toBe(true);
  });

  it("rejects amounts over 1 billion dollars", () => {
    expect(moneyCents.safeParse(1_000_000_000_01).success).toBe(false);
  });
});

describe("positiveMoneyCents", () => {
  it("rejects negative values", () => {
    expect(positiveMoneyCents.safeParse(-1).success).toBe(false);
    expect(positiveMoneyCents.safeParse(0).success).toBe(true);
  });
});

describe("moneyString", () => {
  it("accepts forms like 12, 12.3, 12.34", () => {
    expect(moneyString.safeParse("12").success).toBe(true);
    expect(moneyString.safeParse("12.3").success).toBe(true);
    expect(moneyString.safeParse("12.34").success).toBe(true);
    expect(moneyString.safeParse("").success).toBe(true);
  });

  it("rejects more than 2 decimal places", () => {
    expect(moneyString.safeParse("12.345").success).toBe(false);
  });

  it("rejects negative or non-numeric input", () => {
    expect(moneyString.safeParse("-12").success).toBe(false);
    expect(moneyString.safeParse("twelve").success).toBe(false);
  });
});

describe("aprString", () => {
  it("allows up to 4 decimal places", () => {
    expect(aprString.safeParse("5.2375").success).toBe(true);
    expect(aprString.safeParse("5.23759").success).toBe(false);
  });
});

describe("householdSize", () => {
  it("requires 1–20", () => {
    expect(householdSize.safeParse(1).success).toBe(true);
    expect(householdSize.safeParse(20).success).toBe(true);
    expect(householdSize.safeParse(0).success).toBe(false);
    expect(householdSize.safeParse(21).success).toBe(false);
    expect(householdSize.safeParse(2.5).success).toBe(false);
  });
});

describe("conversions", () => {
  it("dollarsToCents rounds correctly", () => {
    expect(dollarsToCents("12.34")).toBe(1234);
    expect(dollarsToCents("12.345")).toBe(1235); // banker's rounding edge — Math.round rounds half up
    expect(dollarsToCents("")).toBe(0);
  });

  it("aprToBasisPoints multiplies by 100", () => {
    expect(aprToBasisPoints("5.25")).toBe(525);
    expect(aprToBasisPoints("0")).toBe(0);
    expect(aprToBasisPoints("")).toBe(0);
  });
});
