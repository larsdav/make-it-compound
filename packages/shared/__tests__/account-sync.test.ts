/**
 * Account-classification source sync guard — `schemas/domain/account.ts` is the
 * web canonical home and `packages/shared/utils/account.ts` must be its exact
 * mirror (the two cannot import each other: mobile/ is not an npm workspace and
 * can't reach `@/schemas`, and web can't import `@compound/shared`). A
 * divergence here is the drift this test exists to catch — fix
 * `packages/shared/utils/account.ts` to match `schemas/domain/account.ts`.
 *
 * This is load-bearing for net worth: if the two classify an account
 * differently, the same household's net-worth snapshot flips value depending on
 * which client (web vs mobile) wrote it last.
 */

import {
  isAssetAccount as sharedIsAsset,
  isLiabilityAccount as sharedIsLiability,
  computeNetWorthFromAccounts as sharedNetWorth,
  ILLIQUID_ASSET_SUBTYPES as sharedIlliquid,
} from "../utils/account";
import {
  isAssetAccount as webIsAsset,
  isLiabilityAccount as webIsLiability,
  computeNetWorthFromAccounts as webNetWorth,
  ILLIQUID_ASSET_SUBTYPES as webIlliquid,
} from "../../../schemas/domain/account";

// Every (type, subtype) combination the classifier can encounter — the cases
// that actually differed in the 2026-06-29 divergence are the `other` rows.
const CASES: Array<{ type: string; subtype: string | null }> = [
  { type: "depository", subtype: "checking" },
  { type: "depository", subtype: null },
  { type: "investment", subtype: "brokerage" },
  { type: "credit", subtype: "credit card" },
  { type: "loan", subtype: "student" },
  { type: "other", subtype: "property" },
  { type: "other", subtype: "vehicle" },
  { type: "other", subtype: "crypto" }, // ← neither asset nor liability
  { type: "other", subtype: null },      // ← neither asset nor liability
  { type: "unknown", subtype: "weird" },
];

describe("Account classification sync (schemas/domain/account.ts ↔ packages/shared/utils/account.ts)", () => {
  it("ILLIQUID_ASSET_SUBTYPES are identical", () => {
    expect([...sharedIlliquid]).toEqual([...webIlliquid]);
  });

  it("isAssetAccount agrees on every case", () => {
    for (const c of CASES) {
      expect(sharedIsAsset(c.type, c.subtype)).toBe(webIsAsset(c.type, c.subtype));
    }
  });

  it("isLiabilityAccount agrees on every case", () => {
    for (const c of CASES) {
      expect(sharedIsLiability(c.type)).toBe(webIsLiability(c.type));
    }
  });

  it("computeNetWorthFromAccounts agrees on a mixed household portfolio", () => {
    const accounts = [
      { type: "depository", subtype: "checking", balanceCents: 250_00 },
      { type: "investment", subtype: "brokerage", balanceCents: 10_000_00 },
      { type: "credit", subtype: "credit card", balanceCents: 1_200_00 },
      { type: "loan", subtype: "auto", balanceCents: 18_000_00 },
      { type: "other", subtype: "property", balanceCents: 400_000_00 },
      { type: "other", subtype: "crypto", balanceCents: 5_000_00 }, // excluded both sides
      { type: "other", subtype: null, balanceCents: 9_99 },          // excluded both sides
    ];
    const a = sharedNetWorth(accounts);
    const b = webNetWorth(accounts);
    expect(a).toEqual(b);
    // Pin the actual math so a future edit to BOTH files in the same wrong way
    // still trips: assets = 250 + 10,000 + 400,000 (crypto/other excluded);
    // debts = 1,200 + 18,000.
    expect(a.assetsCents).toBe(250_00 + 10_000_00 + 400_000_00);
    expect(a.debtsCents).toBe(1_200_00 + 18_000_00);
    expect(a.netWorthCents).toBe(a.assetsCents - a.debtsCents);
  });

  it("debts use the absolute value (negative credit balances still add to debt)", () => {
    const { debtsCents } = sharedNetWorth([
      { type: "credit", subtype: "card", balanceCents: -500_00 },
    ]);
    expect(debtsCents).toBe(500_00);
  });
});
