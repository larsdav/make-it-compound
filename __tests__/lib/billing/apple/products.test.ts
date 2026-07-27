import { classifyAppleProduct, APPLE_IAP_SKUS } from "@/lib/billing/apple/products";

describe("classifyAppleProduct", () => {
  it.each([
    ["com.makeitcompound.app.base.monthly", "monthly", "base"],
    ["com.makeitcompound.app.base.annual", "annual", "base"],
    ["com.makeitcompound.app.plus.monthly", "monthly", "plus"],
    ["com.makeitcompound.app.plus.annual", "annual", "plus"],
  ])("classifies %s → plan=%s tier=%s", (sku, plan, tier) => {
    expect(classifyAppleProduct(sku)).toEqual({ plan, tier });
  });

  it("returns null for unknown/foreign/empty product ids (unclassified-drop contract)", () => {
    expect(classifyAppleProduct("com.makeitcompound.app.premium.weekly")).toBeNull();
    expect(classifyAppleProduct("com.someoneelse.app.base.monthly")).toBeNull();
    expect(classifyAppleProduct("")).toBeNull();
    expect(classifyAppleProduct(null)).toBeNull();
    expect(classifyAppleProduct(undefined)).toBeNull();
  });

  it("classifies every SKU in the catalog (no orphan SKUs)", () => {
    for (const sku of APPLE_IAP_SKUS) {
      expect(classifyAppleProduct(sku)).not.toBeNull();
    }
  });
});
