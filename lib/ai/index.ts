/**
 * Barrel export — single import surface for the AI layer.
 *
 *   import { categorizePlaidTransactions, searchTransactions } from "@/lib/ai";
 *
 * Individual file imports still work; this just keeps callers from caring
 * which file a helper lives in.
 */

export { aiGatewayFetch } from "./gateway";
export type { AIProvider } from "./gateway";
export { categorizePlaidTransactions } from "./categorize";
export type { CategorizationResult, CategorizationInput } from "./categorize";

export { generateSpendingSummary } from "./spending-summary";

export { summarizeSessionNote } from "./session-summary";

export {
  generateEmbedding,
  upsertTransactionEmbedding,
  deleteTransactionEmbeddings,
  indexSanityContent,
  deleteSanityContent,
  searchContent,
} from "./embeddings";
export type {
  TransactionEmbeddingInput,
  ContentEmbeddingInput,
  ContentSearchResult,
  ContentType,
  ContentTier,
} from "./embeddings";

export { searchTransactions } from "./transaction-search";
export type { TransactionSearchResult } from "./transaction-search";

export { generateReengagementEmail } from "./reengage";
export type { ReengageCopy } from "./reengage";

export type { SpendingByCategory, CategoryDelta } from "./spending-summary";

export { narrateAnomaly } from "./anomaly-narration";
export type { AnomalyContext } from "./anomaly-narration";

export { narrateForecastWeek } from "./forecast-narrative";
export type { ForecastWeekContext } from "./forecast-narrative";

export { suggestTaxLines, TAX_LINES } from "./tax-suggest";
export type { TaxLine, TaxSuggestionMap } from "./tax-suggest";

export { generateTeenSummary } from "./teen-summary";
export type { TeenSummaryContext } from "./teen-summary";
