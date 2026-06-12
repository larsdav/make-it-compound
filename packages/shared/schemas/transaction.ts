/**
 * Client-side input schemas for transaction endpoints. Mirrors of the
 * server route schemas — keep in lockstep with the route files named below.
 */

import { z } from "zod";

/** Query params for GET /api/transactions (app/api/transactions/route.ts). */
export const transactionListQuerySchema = z.object({
  limit:       z.number().int().min(1).max(100).optional(),
  cursor:      z.string().optional(),
  from:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  account_id:  z.string().uuid().optional(),
  category_id: z.union([z.string().uuid(), z.literal("uncategorized")]).optional(),
  q:           z.string().max(100).optional(),
});
export type TransactionListQuery = z.infer<typeof transactionListQuerySchema>;

/** Body for PATCH /api/transactions/[id] (app/api/transactions/[id]/route.ts). */
export const transactionPatchSchema = z.object({
  categoryId:       z.union([z.string().uuid(), z.null()]).optional(),
  notes:            z.string().max(2000).optional(),
  excludedFromRate: z.boolean().optional(),
  /** With a non-null categoryId: learn a household category_rule from this
   *  merchant and back-apply it (the web "Make this a rule" affordance). */
  createRule:       z.boolean().optional(),
});
export type TransactionPatch = z.infer<typeof transactionPatchSchema>;
