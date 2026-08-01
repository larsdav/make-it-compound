import { classifyGooglePlayProduct, GOOGLE_PLAY_SKUS } from "@/lib/billing/google/products";

describe("classifyGooglePlayProduct", () => {
  it.each([
    ["base", "monthly", { plan: "monthly", tier: "base" }],
    ["base", "annual",  { plan: "annual",  tier: "base" }],
    ["plus", "monthly", { plan: "monthly", tier: "plus" }],
    ["plus", "annual",  { plan: "annual",  tier: "plus" }],
  ])("classifies (%s, %s)", (productId, basePlanId, expected) => {
    expect(classifyGooglePlayProduct(productId, basePlanId)).toEqual(expected);
  });

  it("returns null for unknown pairs (dropped, never guessed)", () => {
    expect(classifyGooglePlayProduct("base", "weekly")).toBeNull();
    expect(classifyGooglePlayProduct("premium", "monthly")).toBeNull();
    expect(classifyGooglePlayProduct("base", null)).toBeNull();
    expect(classifyGooglePlayProduct(null, "monthly")).toBeNull();
    expect(classifyGooglePlayProduct(undefined, undefined)).toBeNull();
    // A flat Apple-style id must never classify on the Google path.
    expect(classifyGooglePlayProduct("com.makeitcompound.app.base.monthly", "monthly")).toBeNull();
  });

  it("exposes exactly the two subscription product ids", () => {
    expect([...GOOGLE_PLAY_SKUS].sort()).toEqual(["base", "plus"]);
  });
});
