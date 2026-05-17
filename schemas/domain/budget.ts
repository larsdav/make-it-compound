/**
 * Budget domain schemas.
 *
 * Budgets are stored per (user_id, category_id, month) where month is always
 * the first of the month (YYYY-MM-01).
 */

import { z } from "zod";
import { uuid, positiveMoneyCents, monthStartDate } from "@/schemas/primitives";

export const budgetItemSchema = z.object({
  category_id:   uuid,
  month:         monthStartDate,
  amount_cents:  positiveMoneyCents,
});

export type BudgetItem = z.infer<typeof budgetItemSchema>;

export const budgetUpsertListSchema = z.array(budgetItemSchema).min(1).max(100);

export const copyLastMonthSchema = z.object({
  currentMonthStart: monthStartDate,
});

export const toggleRolloverSchema = z.object({
  budgetId: uuid,
  rollover: z.boolean(),
});
