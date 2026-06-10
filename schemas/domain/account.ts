/**
 * Account domain schemas — Plaid-linked and manually-entered.
 */

import { z } from "zod";
import { shortText, moneyString } from "@/schemas/primitives";

export const accountTypeSchema    = z.enum(["depository", "credit", "loan", "investment", "other"]);
export const accountSubtypeSchema = z.string().trim().max(50);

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
