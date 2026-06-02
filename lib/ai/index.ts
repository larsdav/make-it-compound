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
export { categorizePlaidTransactions } from "./categorize";
export type { CategorizationResult, CategorizationInput } from "./categorize";

export {
  generateEmbedding,
  indexSanityContent,
  deleteSanityContent,
  searchContent,
} from "./embeddings";
export type {
  ContentEmbeddingInput,
  ContentSearchResult,
  ContentType,
  ContentTier,
} from "./embeddings";

export { generateReengagementEmail } from "./reengage";
export type { ReengageCopy } from "./reengage";

export { narrateAnomaly } from "./anomaly-narration";
export type { AnomalyContext } from "./anomaly-narration";

export { narrateForecastWeek } from "./forecast-narrative";
export type { ForecastWeekContext } from "./forecast-narrative";

export { generateTeenSummary } from "./teen-summary";
export type { TeenSummaryContext } from "./teen-summary";
