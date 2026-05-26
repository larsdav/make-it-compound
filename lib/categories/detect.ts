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
// Variants observed in the wild across Chase, Amex, Capital One, Discover,
// student-loan servicers (Nelnet, Mohela), and major mortgage servicers:
//   "INTEREST CHARGE PURCHASES", "FINANCE CHG", "INT CHG",
//   "PERIODIC INTEREST", "DAILY PERIODIC RATE", "INTEREST ADJUSTMENT",
//   "CASH ADVANCE INTEREST", "ACCRUED INTEREST", "MORTGAGE INTEREST",
//   "STUDENT LOAN INTEREST"
const INTEREST_REGEX = /\b(interest\s+(?:charge|payment|adjustment|accrual|accrued)|finance\s+(?:charge|chg)|(?:int|fin)\s+chg|periodic\s+interest|daily\s+periodic\s+rate|cash\s+advance\s+interest|accrued\s+interest|mortgage\s+interest|student\s+loan\s+interest)\b/i;

// Plaid PFC categories that represent inter-account transfers (between
// the user's own depository/savings accounts).
const PFC_ACCOUNT_TRANSFER_PRIMARIES = new Set([
  "TRANSFER_IN",
  "TRANSFER_OUT",
]);

// Plaid PFC category for credit-card + loan payments (depository → liability).
// Kept separate so the UI labels them accurately and the Emergency Fund /
// goal-linking logic in PR 2 only fires on real account-to-account moves,
// not on credit-card payments.
const PFC_LOAN_PAYMENT_PRIMARIES = new Set([
  "LOAN_PAYMENTS",   // credit-card payments + auto/student/mortgage
]);

// Plaid PFC categories that surface on a credit/loan account but represent
// a card reward or statement credit — not real income. A $25 cashback row
// on a Chase card comes through as INCOME_OTHER_INCOME with a negative
// amount; tagged as the user's "Card reward" system category so the
// budget's income aggregation can skip it.
const PFC_REWARD_PRIMARIES = new Set([
  "INCOME",
]);
const PFC_REWARD_DETAILED = new Set([
  // Plaid added these in 2024; covers Chase, Amex, Cap1, Discover statement credits.
  "INCOME_OTHER_INCOME",
  // Loyalty / sign-up bonuses sometimes land here.
  "INCOME_RETIREMENT_PENSION",  // false positives possible on bank accounts — gated by account type below
]);

// Plaid PFC *detailed* categories that mean "this is an interest charge."
// Used as a fallback when the regex misses (lenders use surprising wording).
// Source: https://plaid.com/docs/api/products/transactions/#categories
const PFC_INTEREST_DETAILED = new Set([
  "BANK_FEES_INTEREST_CHARGE",
]);

// Account type → "this is a credit/loan account" for transfer pairing.
const LIABILITY_TYPES = new Set(["credit", "loan"]);

export interface DetectInput {
  plaid_transaction_id: string;
  account_id:           string;     // Plaid account id (matches accounts.plaid_account_id)
  merchant_name:        string;
  raw_name:             string;
  plaid_pfc_primary?:   string | null;
  plaid_pfc_detailed?:  string | null;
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
    // Fallback: Plaid's own PFC tagging catches lender-specific wording the
    // regex misses (e.g. "Adjusted Daily Balance Charge" on some servicers).
    if (tx.plaid_pfc_detailed && PFC_INTEREST_DETAILED.has(tx.plaid_pfc_detailed)) {
      return systemIds.interestId;
    }
  }

  // 2) Account-to-account transfers (depository ↔ depository, etc).
  if (tx.plaid_pfc_primary && PFC_ACCOUNT_TRANSFER_PRIMARIES.has(tx.plaid_pfc_primary)) {
    return systemIds.accountTransferId;
  }

  // 3) Credit-card + loan payments (depository → liability).
  if (tx.plaid_pfc_primary && PFC_LOAN_PAYMENT_PRIMARIES.has(tx.plaid_pfc_primary)) {
    return systemIds.ccPaymentId;
  }

  // 4) Card rewards / statement credits on credit accounts. Gated on the
  //    account being a credit/loan (so a real income deposit on checking
  //    still falls through to the income detector / AI). Either the
  //    primary PFC alone, or a known detailed PFC, qualifies.
  if (accountType && LIABILITY_TYPES.has(accountType)) {
    const primaryReward  = tx.plaid_pfc_primary  && PFC_REWARD_PRIMARIES.has(tx.plaid_pfc_primary);
    const detailedReward = tx.plaid_pfc_detailed && PFC_REWARD_DETAILED.has(tx.plaid_pfc_detailed);
    if (primaryReward || detailedReward) {
      return systemIds.rewardId;
    }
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
