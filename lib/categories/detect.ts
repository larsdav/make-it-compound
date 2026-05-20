/**
 * Sync-time pre-classification for interest charges + intra-account transfers.
 *
 * Runs BEFORE Workers-AI categorization so we don't waste a model call on
 * obvious system transactions, and so AI never overrides an interest charge
 * with "Bank Fees" or similar generic label.
 *
 * Returns a Map<plaid_transaction_id, category_id> for rows we matched.
 * Callers stamp `transactions.category_id` with these BEFORE the AI batch.
 */

import type { SystemCategoryIds } from "./system";

// Matches "INTEREST CHARGE PURCHASES", "FINANCE CHG", "INT CHG", etc.
// Case-insensitive; merchant_name OR raw name are both checked by the caller.
const INTEREST_REGEX = /\b(interest\s+charge|finance\s+charge|int\s+chg|interest\s+chg|fin\s+chg|interest\s+payment|periodic\s+interest)\b/i;

// Plaid PFC categories that almost always represent intra-account transfers.
// Source: https://plaid.com/docs/api/products/transactions/#categories
const PFC_TRANSFER_PRIMARIES = new Set([
  "TRANSFER_IN",
  "TRANSFER_OUT",
  "LOAN_PAYMENTS",   // catches credit-card payments + auto/student/mortgage
]);

// Account type → "this is a credit/loan account" for transfer pairing.
const LIABILITY_TYPES = new Set(["credit", "loan"]);

export interface DetectInput {
  plaid_transaction_id: string;
  account_id:           string;     // Plaid account id (matches accounts.plaid_account_id)
  merchant_name:        string;
  raw_name:             string;
  plaid_pfc_primary?:   string | null;
}

export interface AccountTypeLookup {
  /** Returns Plaid account type ("depository" / "credit" / "loan" / ...) for a Plaid account_id, or null. */
  get(plaidAccountId: string): string | null;
}

export function detectSystemCategory(
  tx:          DetectInput,
  accountType: string | null,
  systemIds:   SystemCategoryIds,
): string | null {
  // 1) Interest charges — only meaningful on credit/loan accounts.
  if (accountType && LIABILITY_TYPES.has(accountType)) {
    if (INTEREST_REGEX.test(tx.merchant_name) || INTEREST_REGEX.test(tx.raw_name)) {
      return systemIds.interestId;
    }
  }

  // 2) Intra-account transfers (credit card payments + loan payments).
  if (tx.plaid_pfc_primary && PFC_TRANSFER_PRIMARIES.has(tx.plaid_pfc_primary)) {
    return systemIds.ccPaymentId;
  }

  return null;
}

export function buildAccountTypeLookup(
  rows: Array<{ plaid_account_id: string | null; type: string }>,
): AccountTypeLookup {
  const map = new Map<string, string>();
  for (const r of rows) {
    if (r.plaid_account_id) map.set(r.plaid_account_id, r.type);
  }
  return {
    get(id: string): string | null {
      return map.get(id) ?? null;
    },
  };
}
