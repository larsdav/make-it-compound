/**
 * Goal domain schemas — savings goals, sinking funds, emergency fund.
 */

import { z } from "zod";
import {
  shortText,
  moneyString,
  optionalIsoDate,
  optionalUuid,
} from "@/schemas/primitives";

export const goalTypeSchema = z.enum([
  "emergency_fund",
  "sinking_fund",
  "savings",
  "investment",
  "purchase",
  "other",
]);

export type GoalType = z.infer<typeof goalTypeSchema>;

export const goalFormSchema = z.object({
  name:           shortText,
  type:           z.string().trim().max(50),
  target_amount:  moneyString,
  current_amount: moneyString,
  target_date:    z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Target date must be YYYY-MM-DD or empty."),
  account_id:     z.string(), // empty string allowed; converted to null at the boundary
});

export type GoalFormInput = z.infer<typeof goalFormSchema>;

export const goalStatusSchema = z.enum(["active", "achieved", "paused", "archived"]);

/** Shape used after the form values have been normalised for an INSERT/UPDATE. */
export const goalRecordSchema = z.object({
  name:                 shortText,
  type:                 goalTypeSchema,
  target_amount_cents:  z.number().int().min(0),
  current_amount_cents: z.number().int().min(0),
  target_date:          optionalIsoDate,
  account_id:           optionalUuid,
  status:               goalStatusSchema,
});

export type GoalRecord = z.infer<typeof goalRecordSchema>;
