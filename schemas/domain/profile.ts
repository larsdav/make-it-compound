/**
 * Profile / user-level domain schemas.
 * Shared between server actions and any future client-side form validators.
 */

import { z } from "zod";
import { shortText, householdSize, moneyString } from "@/schemas/primitives";

/** Form input as it comes from the profile-edit page — all strings. */
export const profileFormSchema = z.object({
  full_name:      z.string().trim().max(100),
  household_size: z.string().regex(/^\d*$/, "Household size must be a whole number."),
  monthly_income: moneyString,
  /** Optional pre-tax monthly saving (401k/HSA/match) — added back into the
   *  FI contribution since take-home income excludes it. See [[lib/income]]. */
  monthly_pretax_contributions: moneyString.optional(),
});

export type ProfileFormInput = z.infer<typeof profileFormSchema>;

/** Decoded form values ready for a DB upsert. */
export const profileUpdateSchema = z.object({
  full_name:                          shortText.nullable(),
  household_size:                     householdSize.nullable(),
  monthly_income_cents:               z.number().int().min(0).max(1_000_000_00).nullable(),
  monthly_pretax_contributions_cents: z.number().int().min(0).max(1_000_000_00).nullable(),
});

export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
