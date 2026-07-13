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

export { withAiBudget, aiBudgetExhausted, recordAiCalls } from "./budget";
export { aiResponseText } from "./response-text";
export { categorizePlaidTransactions } from "./categorize";
export type { CategorizationResult, CategorizationInput } from "./categorize";

export {
  generateEmbedding,
  generateEmbeddings,
  indexSanityContent,
  deleteSanityContent,
  searchContent,
  upsertTransactionEmbeddings,
  deleteTransactionEmbeddings,
  deleteVectorsByIdChunked,
  VECTORIZE_DELETE_MAX_IDS,
  searchTransactions,
} from "./embeddings";
export type {
  ContentEmbeddingInput,
  ContentSearchResult,
  ContentType,
  ContentTier,
  TransactionEmbeddingInput,
  TransactionSearchHit,
} from "./embeddings";

export { generateReengagementEmail } from "./reengage";
export type { ReengageCopy } from "./reengage";

export { narrateAnomaly } from "./anomaly-narration";
export type { AnomalyContext } from "./anomaly-narration";

// Method-aware summary system (Sprint 3) — the public API feature code
// should call; routes to per-method generators in lib/ai/summaries/<method>/.
export {
  generateSessionPrep,
  generateSpendingSummary,
  generateAnomalyNarration,
  generateReengagement,
  MethodNotImplementedError,
} from "./summaries";
export type {
  SessionPrepOutput,
  SpendingSummaryData,
  AnomalySignal,
  ReengagementCopy,
} from "./summaries";

export { narrateForecastWeek } from "./forecast-narrative";
export type { ForecastWeekContext } from "./forecast-narrative";

export { generateTeenSummary } from "./teen-summary";
export type { TeenSummaryContext } from "./teen-summary";
