/**
 * IAP catalog sync guard — packages/shared/iap.ts is the canonical source of
 * truth (mobile loads these SKUs from StoreKit) and lib/billing/apple/products.ts
 * must be its exact mirror (the two files cannot import each other; same
 * constraint as brand.ts). A divergence means the server would classify a
 * product the app doesn't sell, or vice versa — fix the lib mirror to match
 * shared, never the other way around.
 */

import { APPLE_IAP_PRODUCTS as sharedProducts, APPLE_IAP_SKUS as sharedSkus } from "../iap";
import {
  APPLE_IAP_PRODUCTS as webProducts,
  APPLE_IAP_SKUS as webSkus,
} from "../../../lib/billing/apple/products";

describe("IAP catalog sync (packages/shared/iap.ts ↔ lib/billing/apple/products.ts)", () => {
  it("product maps are identical between shared and lib", () => {
    expect(webProducts).toEqual(sharedProducts);
  });

  it("SKU lists are identical and non-empty", () => {
    expect(webSkus).toEqual(sharedSkus);
    expect(webSkus.length).toBeGreaterThan(0);
  });

  it("every SKU carries the reverse-DNS bundle prefix", () => {
    for (const sku of sharedSkus) {
      expect(sku).toMatch(/^com\.makeitcompound\.app\./);
    }
  });
});
