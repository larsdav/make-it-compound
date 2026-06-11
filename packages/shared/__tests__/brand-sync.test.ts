/**
 * Token source sync guard — packages/shared/brand.ts is the canonical source
 * of truth and lib/brand.ts must be its exact mirror (the two files cannot
 * import each other: mobile/ is not an npm workspace and can't reach lib/).
 * A divergence here is the drift this test exists to catch — fix lib/brand.ts
 * to match shared, never the other way around.
 *
 * app/globals.css and mobile/tailwind.config.js carry the same values as
 * literals; they are not covered here (would need a CSS/JS parser) — keep
 * them in sync by hand per the sync rule in packages/shared/brand.ts.
 */

import {
  brand as sharedBrand,
  gradients as sharedGradients,
  lightTokens as sharedLight,
  darkTokens as sharedDark,
  tokens as sharedTokens,
} from "../brand";
import {
  brand as webBrand,
  gradients as webGradients,
  lightTokens as webLight,
  darkTokens as webDark,
  tokens as webTokens,
} from "../../../lib/brand";

describe("Token source sync (packages/shared/brand.ts ↔ lib/brand.ts)", () => {
  it("brand primitives are identical between shared and lib", () => {
    expect(webBrand).toEqual(sharedBrand);
  });

  it("gradients are identical between shared and lib", () => {
    expect(webGradients).toEqual(sharedGradients);
  });

  it("lightTokens are identical between shared and lib", () => {
    expect(webLight).toEqual(sharedLight);
  });

  it("darkTokens are identical between shared and lib", () => {
    expect(webDark).toEqual(sharedDark);
  });

  it("combined tokens export has the same shape on both sides", () => {
    expect(Object.keys(webTokens).sort()).toEqual(
      Object.keys(sharedTokens).sort()
    );
  });

  it("dark surfaces are the ink scale, not deep evergreen", () => {
    // Regression guard for the 2026-06-11 drift: deep-evergreen values must
    // never come back as dark-mode app surfaces (they remain valid as
    // decorative brand primitives only).
    const surfaces = [
      sharedDark.bgPage,
      sharedDark.bgCard,
      sharedDark.bgCardElevated,
      sharedDark.bgSecondary,
      sharedDark.bgInput,
    ];
    for (const value of surfaces) {
      expect(value).not.toBe(sharedBrand.deepEvergreen1);
      expect(value).not.toBe(sharedBrand.deepEvergreen2);
    }
    expect(sharedDark.bgPage).toBe(sharedBrand.ink900);
    expect(sharedDark.bgCard).toBe(sharedBrand.ink800);
  });
});
