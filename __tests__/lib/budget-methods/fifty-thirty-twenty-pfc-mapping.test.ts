/**
 * Tests for resolveFiftyThirtyTwentyPfc (migration 0141) — the static Plaid
 * PFC -> needs/wants mapping used by mapUnmappedToBuckets's pre-AI pass.
 * Pure function, no env mocks needed. See categorize.test.ts for the
 * confidence-gated call-site behavior.
 */
import { resolveFiftyThirtyTwentyPfc } from "@/lib/budget-methods/fifty-thirty-twenty/pfc-mapping";

describe("resolveFiftyThirtyTwentyPfc", () => {
  it("maps FOOD_AND_DRINK_GROCERIES to needs", () => {
    expect(resolveFiftyThirtyTwentyPfc("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES")).toBe("needs");
  });

  it("maps RENT_AND_UTILITIES_RENT to needs", () => {
    expect(resolveFiftyThirtyTwentyPfc("RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT")).toBe("needs");
  });

  it("maps FOOD_AND_DRINK_RESTAURANT to wants, not needs", () => {
    expect(resolveFiftyThirtyTwentyPfc("FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT")).toBe("wants");
  });

  it("maps a bare GENERAL_MERCHANDISE primary to wants via the fallback table", () => {
    expect(resolveFiftyThirtyTwentyPfc("GENERAL_MERCHANDISE", undefined)).toBe("wants");
  });

  it("never returns 'savings' for any mapped code", () => {
    const detailedCodes = [
      "RENT_AND_UTILITIES_RENT", "FOOD_AND_DRINK_GROCERIES", "FOOD_AND_DRINK_RESTAURANT",
      "TRAVEL_FLIGHTS", "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS",
    ];
    for (const detailed of detailedCodes) {
      expect(resolveFiftyThirtyTwentyPfc(null, detailed)).not.toBe("savings");
    }
  });

  it("returns null for an unmapped code (falls through to AI)", () => {
    expect(resolveFiftyThirtyTwentyPfc("BANK_FEES", "BANK_FEES_ATM_FEES")).toBeNull();
  });

  it("returns null when both primary and detailed are absent", () => {
    expect(resolveFiftyThirtyTwentyPfc(null, null)).toBeNull();
  });

  it("is case-insensitive on the input codes", () => {
    expect(resolveFiftyThirtyTwentyPfc(null, "food_and_drink_groceries")).toBe("needs");
  });
});
