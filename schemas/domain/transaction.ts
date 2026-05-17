/**
 * Transaction domain schemas — manual entry, edits, CSV import, splits, rules.
 */

import { z } from "zod";
import {
  uuid,
  shortText,
  mediumText,
  longText,
  moneyString,
  isoDate,
} from "@/schemas/primitives";

export const updateCategorySchema = z.object({
  id:          uuid,
  category_id: uuid.nullable(),
});

export const updateNoteSchema = z.object({
  id:    uuid,
  notes: longText,
});

export const bulkUpdateCategorySchema = z.object({
  ids:         z.array(uuid).min(1).max(500),
  category_id: uuid.nullable(),
});

// ── CSV import ────────────────────────────────────────────────────────────────

export const csvRowSchema = z.object({
  date:        isoDate,
  name:        mediumText,
  amount:      moneyString,
  is_income:   z.boolean(),
  account_id:  uuid,
  category_id: uuid.optional(),
});

export type CsvRow = z.infer<typeof csvRowSchema>;

export const csvImportSchema = z.array(csvRowSchema).min(1).max(500);

// ── Splits ────────────────────────────────────────────────────────────────────

export const splitInputSchema = z.object({
  category_id: uuid.nullable(),
  amount:      moneyString,
  note:        z.string().max(200),
});

export type SplitInput = z.infer<typeof splitInputSchema>;

export const splitTransactionSchema = z.object({
  transactionId: uuid,
  splits:        z.array(splitInputSchema).min(2).max(20),
});

// ── Category rules ────────────────────────────────────────────────────────────

export const ruleMatchTypeSchema = z.enum(["contains", "startsWith", "exact"]);

export const ruleInputSchema = z.object({
  pattern:     mediumText,
  match_type:  ruleMatchTypeSchema,
  category_id: uuid,
});

export type RuleInput = z.infer<typeof ruleInputSchema>;

// ── Manual transaction ────────────────────────────────────────────────────────

export const manualTransactionSchema = z.object({
  account_id:  uuid,
  category_id: uuid.optional(),
  date:        isoDate,
  name:        mediumText,
  amount:      moneyString,
  is_income:   z.boolean(),
  notes:       longText.optional(),
});

export type ManualTransactionInput = z.infer<typeof manualTransactionSchema>;

// ── Manual category ───────────────────────────────────────────────────────────

export const categoryInputSchema = z.object({
  name:       shortText,
  icon:       z.string().max(10).optional(),
  color:      z.string().regex(/^#[0-9a-fA-F]{6}$/, "Color must be a hex code like #ff6600.").optional(),
  is_income:  z.boolean().optional(),
  sort_order: z.number().int().min(0).max(9999).optional(),
});

export type CategoryInput = z.infer<typeof categoryInputSchema>;
