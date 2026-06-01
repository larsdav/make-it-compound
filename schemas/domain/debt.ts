/**
 * Debt domain schemas.
 *
 * APR is stored as integer basis-points (5.25 % = 525 bp).
 * Balances stored as integer cents.
 */

import { z } from "zod";
import {
  shortText,
  moneyString,
  aprString,
} from "@/schemas/primitives";

export const debtTypeSchema = z.enum([
  "credit_card",
  "student_loan",
  "auto_loan",
  "mortgage",
  "personal_loan",
  "medical",
  "other",
]);

export const payoffStrategySchema = z.enum(["avalanche", "snowball"]);

export const debtFormSchema = z.object({
  name:             shortText,
  type:             z.string().trim().max(50),
  balance:          moneyString,
  original_balance: moneyString,
  apr:              aprString,
  min_payment:      moneyString,
  payoff_strategy:  z.enum(["avalanche", "snowball", ""]),
  account_id:       z.string(),
});

export type DebtFormInput = z.infer<typeof debtFormSchema>;

// Manual payment against a debt. Positive = payment (reduces balance),
// negative = charge/correction (increases balance). Amount in cents.
// Mirrors schemas/domain/goals.contributionSchema.
export const debtPaymentSchema = z.object({
  amount: z.number().int().min(-1_000_000_00).max(1_000_000_00),
  note:   z.string().trim().max(200).optional().nullable(),
});

export type DebtPayment = z.infer<typeof debtPaymentSchema>;
