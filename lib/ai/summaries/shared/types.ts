/**
 * Method-aware AI summaries — shared output types (Sprint 3).
 *
 * Output shapes are METHOD-AGNOSTIC (CLAUDE.md rule): every method's
 * session-prep returns SessionPrepData, every spending summary returns
 * SpendingSummaryData, etc. Method-specific styling lives in the prompts,
 * not the type system — the UI renders one shape regardless of method.
 */

import { z } from "zod";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import type { InsightType } from "@/lib/ai/insights";

// ── Session prep ────────────────────────────────────────────────────────────

export const sessionPrepDataSchema = z.object({
  headline:           z.string().min(1).max(300),
  talkingPoints:      z.array(z.string()).max(8),
  suggestedQuestions: z.array(z.string()).max(8),
  wins:               z.array(z.string()).max(8),
});
export type SessionPrepData = z.infer<typeof sessionPrepDataSchema>;

/** What the public API returns — the data plus which method framed it
 *  (rendered as a badge in any UI that shows AI summaries). */
export interface SessionPrepOutput extends SessionPrepData {
  method: BudgetMethod | null;
}

export interface SessionPrepArgs {
  coachId: string;
  clientId: string;
}

// ── Spending summary (dashboard weekly insight) ─────────────────────────────

export interface SpendingSummaryData {
  insight: string;
  insightType: InsightType;
}

// ── Anomaly narration ───────────────────────────────────────────────────────

export interface AnomalySignal {
  category: string;
  percentAbove: number;
  currentSpendCents: number;
  averageSpendCents: number;
}

// ── Re-engagement email ─────────────────────────────────────────────────────

export interface ReengagementCopy {
  subject: string;
  previewText: string;
  bodyHeadline: string;
}
