/**
 * Zod schemas for Plaid API response shapes.
 *
 * We validate Plaid responses before using them so a breaking API change
 * fails loudly at our boundary instead of silently corrupting DB writes.
 *
 * Schemas mirror the subset of the Plaid surface we actually consume. Every
 * unknown field is preserved via `passthrough()` so a Plaid additive change
 * doesn't break validation.
 */

import { z } from "zod";

// ── Webhook verification key ──────────────────────────────────────────────────

/** /webhook_verification_key/get response payload. */
export const plaidVerificationKeySchema = z.object({
  key: z
    .object({
      alg:           z.string(),
      created_at:    z.number().optional(),
      crv:           z.string().optional(),
      expired_at:    z.number().nullable().optional(),
      kid:           z.string(),
      kty:           z.string(),
      use:           z.string(),
      x:             z.string().optional(),
      y:             z.string().optional(),
    })
    .passthrough(),
  request_id: z.string().optional(),
}).passthrough();

export type PlaidVerificationKey = z.infer<typeof plaidVerificationKeySchema>;

// ── Link token ────────────────────────────────────────────────────────────────

export const plaidLinkTokenSchema = z.object({
  link_token:  z.string(),
  expiration:  z.string(),
  request_id:  z.string().optional(),
}).passthrough();

// ── Item exchange ─────────────────────────────────────────────────────────────

export const plaidItemExchangeSchema = z.object({
  access_token: z.string().min(10),
  item_id:      z.string().min(1),
  request_id:   z.string().optional(),
}).passthrough();

// ── Accounts ──────────────────────────────────────────────────────────────────

export const plaidAccountBalancesSchema = z.object({
  available:     z.number().nullable(),
  current:       z.number().nullable(),
  iso_currency_code: z.string().nullable(),
  limit:         z.number().nullable().optional(),
  unofficial_currency_code: z.string().nullable().optional(),
}).passthrough();

export const plaidAccountSchema = z.object({
  account_id:    z.string(),
  name:          z.string(),
  official_name: z.string().nullable().optional(),
  mask:          z.string().nullable().optional(),
  type:          z.string(),
  subtype:       z.string().nullable().optional(),
  balances:      plaidAccountBalancesSchema,
}).passthrough();

export const plaidAccountsResponseSchema = z.object({
  accounts:   z.array(plaidAccountSchema),
  item:       z.object({}).passthrough(),
  request_id: z.string().optional(),
}).passthrough();

// ── Transactions /sync ────────────────────────────────────────────────────────

export const plaidLocationSchema = z.object({
  address:      z.string().nullable().optional(),
  city:         z.string().nullable().optional(),
  region:       z.string().nullable().optional(),
  postal_code:  z.string().nullable().optional(),
  country:      z.string().nullable().optional(),
  lat:          z.number().nullable().optional(),
  lon:          z.number().nullable().optional(),
  store_number: z.string().nullable().optional(),
}).passthrough();

export const plaidCounterpartySchema = z.object({
  name:             z.string().nullable().optional(),
  type:             z.string().nullable().optional(),
  logo_url:         z.string().nullable().optional(),
  website:          z.string().nullable().optional(),
  entity_id:        z.string().nullable().optional(),
  confidence_level: z.string().nullable().optional(),
}).passthrough();

export const plaidPersonalFinanceCategorySchema = z.object({
  primary:          z.string().nullable().optional(),
  detailed:         z.string().nullable().optional(),
  confidence_level: z.string().nullable().optional(),
}).passthrough();

export const plaidTransactionSchema = z.object({
  transaction_id: z.string(),
  account_id:     z.string(),
  amount:         z.number(),
  iso_currency_code: z.string().nullable().optional(),
  date:           z.string(), // YYYY-MM-DD
  authorized_date: z.string().nullable().optional(),
  datetime:            z.string().nullable().optional(),
  authorized_datetime: z.string().nullable().optional(),
  name:           z.string(),
  merchant_name:  z.string().nullable().optional(),
  pending:        z.boolean(),
  pending_transaction_id: z.string().nullable().optional(),
  category:       z.array(z.string()).nullable().optional(),
  payment_channel: z.string().optional(),
  location:              plaidLocationSchema.nullable().optional(),
  counterparties:         z.array(plaidCounterpartySchema).nullable().optional(),
  personal_finance_category: plaidPersonalFinanceCategorySchema.nullable().optional(),
  personal_finance_category_icon_url: z.string().nullable().optional(),
  website:          z.string().nullable().optional(),
  logo_url:         z.string().nullable().optional(),
  transaction_type: z.string().nullable().optional(),
  transaction_code: z.string().nullable().optional(),
}).passthrough();

export const plaidTransactionsSyncSchema = z.object({
  added:        z.array(plaidTransactionSchema),
  modified:     z.array(plaidTransactionSchema),
  removed:      z.array(z.object({ transaction_id: z.string() }).passthrough()),
  next_cursor:  z.string(),
  has_more:     z.boolean(),
  request_id:   z.string().optional(),
}).passthrough();

// ── Item ──────────────────────────────────────────────────────────────────────

export const plaidItemRemoveSchema = z.object({
  request_id: z.string().optional(),
}).passthrough();

// ── Error envelope ────────────────────────────────────────────────────────────

export const plaidErrorSchema = z.object({
  error_type:     z.string(),
  error_code:     z.string(),
  error_message:  z.string().optional(),
  display_message: z.string().nullable().optional(),
  request_id:     z.string().optional(),
}).passthrough();
