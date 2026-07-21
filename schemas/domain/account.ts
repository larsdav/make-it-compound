/**
 * Account domain schemas — Plaid-linked and manually-entered.
 */

import { z } from "zod";
import { shortText, moneyString } from "@/schemas/primitives";

export const accountTypeSchema    = z.enum(["depository", "credit", "loan", "investment", "other"]);
export const accountSubtypeSchema = z.string().trim().max(50);

/**
 * Tax buckets (migration 0143, accounts.tax_treatment). Orthogonal to
 * type/subtype: a 'money market' can be taxable OR sit inside an IRA. Drives
 * the HSA vault ('hsa' identifies the account) and the FIRE planning engine's
 * contribution/drawdown treatment. NULL/undefined = untagged — readers must
 * treat that as "no bucket", never default to 'taxable'.
 */
export const TAX_TREATMENTS = ["taxable", "traditional", "roth", "hsa", "529", "cash"] as const;
export const taxTreatmentSchema = z.enum(TAX_TREATMENTS);
export type TaxTreatment = (typeof TAX_TREATMENTS)[number];

/**
 * Illiquid asset subtypes (held under type='other'): real estate and vehicles
 * with a manually maintained valuation. They count toward NET WORTH asset
 * totals via isAssetAccount, but MUST NOT enter liquid/FI math
 * (lib/freedom-inputs.ts) or cash-flow aggregates — you can't spend a house.
 */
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
 *  account's current balance — callers map their own column (web
 *  `current_balance_cents`, mobile `currentBalanceCents`) onto it. */
export interface NetWorthAccountInput {
  type:         string;
  subtype?:     string | null;
  balanceCents: number;
}

/**
 * The ONE net-worth reducer (CLAUDE.md "asset/liability classification has one
 * home"). Sums assets via {@link isAssetAccount} and debts via
 * {@link isLiabilityAccount} — never an inline `type === 'credit'` check. An
 * account that is neither (e.g. a `type='other'` row without a property/vehicle
 * subtype) contributes to neither side, so it can't silently inflate assets.
 *
 * Mirrored verbatim in `packages/shared/utils/account.ts` for the mobile client
 * (which can't import `@/schemas`); the two are pinned identical by
 * `packages/shared/__tests__/account-sync.test.ts`.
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

export const accountFormSchema = z.object({
  name:              shortText,
  institution_name:  z.string().trim().max(100),
  mask:              z.string().trim().max(10),
  type:              z.string().trim().max(50),
  subtype:           z.string().trim().max(50),
  current_balance:   moneyString,
  available_balance: moneyString,
});

export type AccountFormInput = z.infer<typeof accountFormSchema>;
