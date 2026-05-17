/**
 * Account domain schemas — Plaid-linked and manually-entered.
 */

import { z } from "zod";
import { shortText, moneyString } from "@/schemas/primitives";

export const accountTypeSchema    = z.enum(["depository", "credit", "loan", "investment", "other"]);
export const accountSubtypeSchema = z.string().trim().max(50);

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
