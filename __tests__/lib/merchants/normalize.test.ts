import { normalizeMerchant, isUsableRuleKey } from "@/lib/merchants/normalize";

describe("normalizeMerchant", () => {
  test("uppercases and trims", () => {
    expect(normalizeMerchant("  starbucks  ")).toBe("STARBUCKS");
  });

  test("collapses whitespace", () => {
    expect(normalizeMerchant("Whole   Foods   Market")).toBe("WHOLE FOODS MARKET");
  });

  test("strips trailing asterisk-id (Amazon order pattern)", () => {
    expect(normalizeMerchant("AMZN MKTP US*1A2B3")).toBe("AMZN MKTP US");
    expect(normalizeMerchant("AMZN MKTP US*9X8Y7")).toBe("AMZN MKTP US");
  });

  test("strips trailing pound-id", () => {
    expect(normalizeMerchant("WALMART STORE #12345")).toBe("WALMART STORE");
  });

  test("strips trailing 4+ digit run", () => {
    expect(normalizeMerchant("TARGET 00012345")).toBe("TARGET");
  });

  test("preserves 3-or-fewer trailing digits (not store codes)", () => {
    // "STORE 12" is too short to be a store code we're confident about
    // — keep as-is to avoid over-collapsing.
    expect(normalizeMerchant("ROOM 237")).toBe("ROOM 237");
  });

  test("strips Plaid prefixes", () => {
    expect(normalizeMerchant("POS DEBIT STARBUCKS 1234")).toBe("STARBUCKS");
    expect(normalizeMerchant("CHECKCARD 0123 NETFLIX")).toBe("NETFLIX");
    expect(normalizeMerchant("RECURRING PAYMENT SPOTIFY USA")).toBe("SPOTIFY USA");
  });

  test("strips trailing date stamp", () => {
    expect(normalizeMerchant("UBER TRIP 03/15")).toBe("UBER TRIP");
    expect(normalizeMerchant("UBER TRIP 03/15/2026")).toBe("UBER TRIP");
  });

  test("handles stacked trailing junk (date + store + order id)", () => {
    expect(normalizeMerchant("AMZN MKTP US 03/15 *1A2B3")).toBe("AMZN MKTP US");
  });

  test("idempotent", () => {
    const once = normalizeMerchant("AMZN MKTP US*1A2B3");
    expect(normalizeMerchant(once)).toBe(once);
  });

  test("empty / null / undefined", () => {
    expect(normalizeMerchant("")).toBe("");
    expect(normalizeMerchant(null)).toBe("");
    expect(normalizeMerchant(undefined)).toBe("");
    expect(normalizeMerchant("   ")).toBe("");
  });

  test("memoized: repeated calls return identical results", () => {
    // The cache must not change observable output — same raw in, same out,
    // every time (the recurring detectors lean on this across large scans).
    const raw = "AMZN MKTP US*1A2B3";
    const first = normalizeMerchant(raw);
    for (let i = 0; i < 100; i++) {
      expect(normalizeMerchant(raw)).toBe(first);
    }
    expect(first).toBe("AMZN MKTP US");
  });

  test("memoized: cache survives past its clear threshold without corrupting output", () => {
    // Push well past CACHE_MAX (5000) distinct keys to force at least one
    // clear(), then confirm a previously-seen key still normalizes correctly.
    for (let i = 0; i < 6000; i++) normalizeMerchant(`MERCHANT ${i} #${i}0000`);
    expect(normalizeMerchant("NETFLIX")).toBe("NETFLIX");
    expect(normalizeMerchant("AMZN MKTP US*9X8Y7")).toBe("AMZN MKTP US");
  });
});

describe("isUsableRuleKey", () => {
  test("rejects too-short keys", () => {
    expect(isUsableRuleKey("ATM")).toBe(false);
    expect(isUsableRuleKey("")).toBe(false);
  });
  test("accepts reasonable keys", () => {
    expect(isUsableRuleKey("UBER")).toBe(true);
    expect(isUsableRuleKey("AMZN MKTP US")).toBe(true);
  });
  test("rejects pathologically long keys", () => {
    expect(isUsableRuleKey("X".repeat(101))).toBe(false);
  });
});
