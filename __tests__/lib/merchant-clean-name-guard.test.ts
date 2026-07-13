/**
 * Credibility guard for AI-proposed merchant display names
 * (lib/merchants/clean-name-guard.ts).
 *
 * Regression anchor: the 2026-07-13 "Idwaste" subscription — the categorize
 * model returned "Idwaste" as the cleaned name for `WCI*ACESOLIDWASTE`
 * (a mid-word slice of `acesol·idwaste`), which became
 * merchant_name_normalized and labeled the bill "Idwaste" on every surface.
 */

import { isCredibleMerchantCleanup } from "@/lib/merchants/clean-name-guard";

describe("isCredibleMerchantCleanup", () => {
  it("rejects the Idwaste hallucination (mid-word slice)", () => {
    expect(isCredibleMerchantCleanup("WCI*ACESOLIDWASTE", "Idwaste")).toBe(false);
  });

  it("accepts the correct cleanup of the same descriptor", () => {
    expect(isCredibleMerchantCleanup("WCI*ACESOLIDWASTE", "Ace Solid Waste")).toBe(true);
    expect(isCredibleMerchantCleanup("WCI*ACESOLIDWASTE", "AceSolidWaste")).toBe(true);
  });

  it("accepts token-prefix cleanups (suffix noise stripped)", () => {
    expect(isCredibleMerchantCleanup("AMAZON.COM*1A2B3", "Amazon")).toBe(true);
    expect(isCredibleMerchantCleanup("NETFLIX.COM", "Netflix")).toBe(true);
    expect(isCredibleMerchantCleanup("SPOTIFYUSA", "Spotify")).toBe(true);
  });

  it("accepts cleanups anchored past a processor prefix", () => {
    expect(isCredibleMerchantCleanup("SQ *JOES COFFEE", "Joes Coffee")).toBe(true);
    expect(isCredibleMerchantCleanup("TST* THE DINER", "The Diner")).toBe(true);
    expect(isCredibleMerchantCleanup("PAYPAL *STEAMGAMES", "SteamGames")).toBe(true);
  });

  it("accepts a name equal to the raw descriptor (identity cleanup)", () => {
    expect(isCredibleMerchantCleanup("Costco", "Costco")).toBe(true);
    expect(isCredibleMerchantCleanup("MICROSOFT*XBOX", "Microsoft")).toBe(true);
  });

  it("rejects brand expansions the raw descriptor doesn't contain", () => {
    // Indistinguishable from hallucination by construction — the raw
    // descriptor is kept instead. Enrich supplies real brand names for
    // merchants it knows (the AI pass only runs when Enrich hasn't).
    expect(isCredibleMerchantCleanup("MSFT*XBOX", "Microsoft")).toBe(false);
  });

  it("rejects unrelated inventions and mid-token slices", () => {
    expect(isCredibleMerchantCleanup("WCI*ACESOLIDWASTE", "Waste")).toBe(false); // mid-token
    expect(isCredibleMerchantCleanup("SHELL OIL 5744", "BP")).toBe(false);
    expect(isCredibleMerchantCleanup("CHECKCARD 0612 GROCERY", "Whole Foods")).toBe(false);
  });

  it("rejects empty and single-character cleanups", () => {
    expect(isCredibleMerchantCleanup("AMAZON.COM", "")).toBe(false);
    expect(isCredibleMerchantCleanup("AMAZON.COM", "A")).toBe(false);
  });

  it("handles raw strings with no alphanumeric tokens", () => {
    expect(isCredibleMerchantCleanup("***", "Anything")).toBe(false);
  });

  it("is case- and punctuation-insensitive", () => {
    expect(isCredibleMerchantCleanup("apple.com/bill", "Apple")).toBe(true);
    expect(isCredibleMerchantCleanup("APPLE.COM/BILL", "apple.com bill")).toBe(true);
  });
});
