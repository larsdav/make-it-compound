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
