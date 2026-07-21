/**
 * HSA vault input schemas (hsa_reimbursables, migration 0144).
 * Contract: specs/financial-planning.md §HSA vault.
 */

import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

/** Tag an expense as HSA-reimbursable — from a transaction (transactionId
 *  set, amount defaulting to the txn amount but overridable down to the
 *  eligible portion) or as a manual/cash entry (no transactionId; amount +
 *  serviceDate + provider entered by hand). */
export const hsaReimbursableCreateSchema = z.object({
  transactionId: z.string().uuid().nullish(),
  attachmentId:  z.string().uuid().nullish(),
  amountCents:   z.number().int().positive().max(10_000_000_00),
  serviceDate:   isoDate.optional(), // required for manual entries; defaults to txn date otherwise
  provider:      z.string().trim().max(120).nullish(),
  notes:         z.string().trim().max(500).nullish(),
}).refine((v) => v.transactionId != null || v.serviceDate != null, {
  message: "serviceDate is required for manual entries",
  path: ["serviceDate"],
});

export const hsaReimbursablePatchSchema = z.object({
  amountCents: z.number().int().positive().max(10_000_000_00).optional(),
  serviceDate: isoDate.optional(),
  provider:    z.string().trim().max(120).nullable().optional(),
  notes:       z.string().trim().max(500).nullable().optional(),
  status:      z.enum(["unreimbursed", "reimbursed"]).optional(),
});

export type HsaReimbursableCreateInput = z.infer<typeof hsaReimbursableCreateSchema>;
export type HsaReimbursablePatchInput  = z.infer<typeof hsaReimbursablePatchSchema>;
