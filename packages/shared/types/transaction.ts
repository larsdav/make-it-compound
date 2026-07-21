/**
 * Transaction + category wire types.
 *
 * These are re-exports from the repo-root `schemas/api/responses.ts` —
 * the single source of truth the server routes `satisfies`. Do NOT
 * hand-write transaction shapes here; if a route changes, change the
 * root schema and both clients pick it up.
 */

export type {
  TransactionResponse as Transaction,
  TransactionDetailResponse as TransactionDetail,
  ReceiptInboxItem,
  ReceiptInboxResponse,
  /** HSA vault (migration 0144; Plus-gated) — the shoebox for qualified
   *  medical expenses, tracked as future tax-free reimbursement claims.
   *  See app/api/hsa/vault + app/api/hsa/reimbursables on the server. */
  HsaReimbursableResponse as HsaReimbursable,
  HsaVaultResponse,
  TransactionsResponse,
  BucketTransactionRow,
  BucketTransactionsResponse,
  TransferPairLegResponse,
  SuggestedTransferPairResponse as SuggestedTransferPair,
  TransferPairsResponse,
  TransferPairMutationResponse,
  PlannedEventCreateResponse,
  PlannedEventDeleteResponse,
  CategoryResponse as Category,
  CategoriesResponse,
  CategoryRuleIssue,
  CategoryRuleResponse as CategoryRule,
  CategoryRulesResponse,
  RecurringMerchantResponse,
  RecurringResponse,
} from "../../../schemas/api/responses";
