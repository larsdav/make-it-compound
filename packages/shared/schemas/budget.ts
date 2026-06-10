/**
 * Client-side input schemas for budget endpoints. Mirrors of the server
 * route schemas in app/api/budget/route.ts — keep in lockstep.
 */

import { z } from "zod";

/** Month key used across budget endpoints. The server's key is the FULL
 *  first-of-month date "YYYY-MM-01" (app/api/budget/route.ts) — clients
 *  building it from a "YYYY-MM" UI key must append "-01". */
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/);

/** One upsert item for PUT /api/budget (upserts by category+month). */
export const budgetPutItemSchema = z.object({
  categoryId:  z.string().uuid(),
  month:       monthSchema,
  amountCents: z.number().int().min(0).max(100_000_00),
});

/** Body for PUT /api/budget. */
export const budgetPutBodySchema = z.object({
  items: z.array(budgetPutItemSchema).max(200),
});

export type BudgetPutItem = z.infer<typeof budgetPutItemSchema>;
export type BudgetPutBody = z.infer<typeof budgetPutBodySchema>;
