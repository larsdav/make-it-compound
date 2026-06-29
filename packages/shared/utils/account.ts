/**
 * Account classification + net-worth math shared by web and mobile.
 *
 * EXACT MIRROR of the pure functions in `schemas/domain/account.ts` (the web
 * canonical home). The two files cannot import each other — mobile/ is not an
 * npm workspace and can't reach `@/schemas`, and web can't import
 * `@compound/shared`. A divergence here is the drift the guard test
 * (`packages/shared/__tests__/account-sync.test.ts`) exists to catch — fix this
 * file to match `schemas/domain/account.ts`, never the other way around.
 *
 * This is load-bearing: net-worth assets/debts MUST classify identically on
 * both platforms, otherwise the same household's net-worth snapshot flips value
 * depending on which client wrote it last (the 2026-06-29 mobile divergence:
 * mobile counted every non-credit/loan account as an asset, web used
 * isAssetAccount, so a `type='other'` non-property account diverged).
 */

/** Illiquid asset subtypes (held under type='other'): real estate and vehicles
 *  with a manually maintained valuation. Count toward net-worth assets, but
 *  MUST stay out of liquid/FI math. */
export const ILLIQUID_ASSET_SUBTYPES = ["property", "vehicle"] as const;

/** True when the account's balance counts toward net-worth ASSETS. */
export function isAssetAccount(type: string, subtype?: string | null): boolean {
  if (type === "depository" || type === "investment") return true;
  return type === "other" && subtype != null &&
    (ILLIQUID_ASSET_SUBTYPES as readonly string[]).includes(subtype);
}

/** True when the account's balance counts toward net-worth DEBTS. */
export function isLiabilityAccount(type: string): boolean {
  return type === "credit" || type === "loan";
}

/** Minimal account shape the net-worth reducer needs. `balanceCents` is the
 *  account's current balance — callers map their own column onto it. */
export interface NetWorthAccountInput {
  type:         string;
  subtype?:     string | null;
  balanceCents: number;
}

/**
 * The ONE net-worth reducer. Sums assets via isAssetAccount and debts via
 * isLiabilityAccount — never an inline `type === 'credit'` check. An account
 * that is neither contributes to neither side.
 */
export function computeNetWorthFromAccounts(
  accounts: readonly NetWorthAccountInput[],
): { assetsCents: number; debtsCents: number; netWorthCents: number } {
  let assetsCents = 0;
  let debtsCents  = 0;
  for (const a of accounts) {
    if (isAssetAccount(a.type, a.subtype)) assetsCents += a.balanceCents;
    else if (isLiabilityAccount(a.type))   debtsCents  += Math.abs(a.balanceCents);
  }
  return { assetsCents, debtsCents, netWorthCents: assetsCents - debtsCents };
}
