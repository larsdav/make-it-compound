/**
 * Method-aware AI summaries — the PUBLIC API (Sprint 3).
 *
 * Feature code calls these four functions only; the router dispatches to the
 * per-method generator folders (lib/ai/summaries/<method>/). Output shapes
 * are method-agnostic — method-specific styling lives in the prompts.
 *
 * Method resolution uses the central resolver (coach override → own setup →
 * coach default). A client with NO method falls back to the pre-Sprint-3
 * method-neutral generators (lib/ai/{insights,anomaly-narration,reengage}),
 * so consumers without a budget setup keep their existing experience. A
 * method without generators ('custom') raises MethodNotImplementedError for
 * session prep (the UI shows its generic "Unable to generate" state) and
 * falls back to the neutral generator for the always-deliver surfaces
 * (anomaly narration, re-engagement, spending summary).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { generateInsight, type InsightInput } from "@/lib/ai/insights";
import { narrateAnomaly, anomalyFallbackText } from "@/lib/ai/anomaly-narration";
import { generateReengagementEmail, REENGAGE_FALLBACK } from "@/lib/ai/reengage";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { logger } from "@/lib/log";
import { generatorsFor, MethodNotImplementedError } from "@/lib/ai/summaries/router";
import type {
  AnomalySignal,
  ReengagementCopy,
  SessionPrepData,
  SessionPrepOutput,
  SpendingSummaryData,
} from "@/lib/ai/summaries/shared/types";

export { MethodNotImplementedError } from "@/lib/ai/summaries/router";
export type {
  AnomalySignal,
  ReengagementCopy,
  SessionPrepData,
  SessionPrepOutput,
  SpendingSummaryData,
} from "@/lib/ai/summaries/shared/types";
export { sessionPrepDataSchema } from "@/lib/ai/summaries/shared/types";

const log = logger.child({ module: "ai.summaries" });

function currentWeekKey(d = new Date()): string {
  const start = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const diff = (d.getTime() - start.getTime()) / 86_400_000;
  const week = Math.floor((diff + start.getUTCDay()) / 7);
  return `${d.getUTCFullYear()}-W${week.toString().padStart(2, "0")}`;
}

/**
 * Coach pre-session prep, framed in the client's budget method. Null = model
 * unavailable/unparseable (caller surfaces "Unable to generate" + retry).
 * Throws MethodNotImplementedError for methods without generators.
 */
export async function generateSessionPrep(
  env: CompoundEnv,
  coachId: string,
  clientId: string,
): Promise<SessionPrepOutput | null> {
  // AI opt-out (Privacy Policy §9) gates on the CLIENT whose data the model
  // would read — null surfaces the route's standard "unable to generate".
  if (await isAiOptedOut(clientId, env)) return null;

  const method = await resolveClientBudgetMethod(env, clientId);
  // No method yet → the plan-agnostic prep is the plan-ahead template with
  // an empty setup block; route through plan_ahead (its block degrades to
  // "no budget setup on file"), but report method=null to the UI badge.
  const generators = generatorsFor("session-prep", method ?? "plan_ahead");
  const data: SessionPrepData | null = await generators.sessionPrep(env, { coachId, clientId });
  return data ? { ...data, method } : null;
}

/**
 * Weekly dashboard spending summary, framed in the user's budget method.
 * Null = no AI output (caller renders its deterministic fallback).
 */
export async function generateSpendingSummary(
  env: CompoundEnv,
  userId: string,
  input: InsightInput,
): Promise<SpendingSummaryData | null> {
  // AI opt-out — null makes the caller render its deterministic fallback.
  if (await isAiOptedOut(userId, env)) return null;

  try {
    const method = await resolveClientBudgetMethod(env, userId);
    if (method) {
      const result = await generatorsFor("spending-summary", method).spendingSummary(env, userId, input);
      if (result) return result;
    }
  } catch (err) {
    if (!(err instanceof MethodNotImplementedError)) {
      log.error("spending_summary_failed", { userId, err });
    }
  }
  // Method-neutral generator — also the degrade path when the method-specific
  // one returns nothing (e.g. setup row missing despite resolution).
  return generateInsight(input, env);
}

/**
 * One-sentence anomaly alert, framed in the user's budget method. Always
 * returns SOMETHING readable — the neutral narrator is the fallback.
 */
export async function generateAnomalyNarration(
  env: CompoundEnv,
  userId: string,
  signal: AnomalySignal,
): Promise<string> {
  // AI opt-out — the alert still lands, with the deterministic template.
  if (await isAiOptedOut(userId, env)) {
    return anomalyFallbackText({
      category:     signal.category,
      percentAbove: signal.percentAbove,
      currentSpend: signal.currentSpendCents,
      averageSpend: signal.averageSpendCents,
    });
  }

  try {
    const method = await resolveClientBudgetMethod(env, userId);
    if (method) {
      return await generatorsFor("anomaly-narration", method).anomalyNarration(env, signal);
    }
  } catch (err) {
    if (!(err instanceof MethodNotImplementedError)) {
      log.error("anomaly_narration_failed", { userId, err });
    }
  }
  return narrateAnomaly(
    {
      category:     signal.category,
      percentAbove: signal.percentAbove,
      currentSpend: signal.currentSpendCents,
      averageSpend: signal.averageSpendCents,
    },
    env,
  );
}

/**
 * Re-engagement email copy, framed in the user's budget method. Cached
 * per-user per-week (same cadence as the neutral generator, which keeps its
 * own cache). Always returns usable copy.
 */
export async function generateReengagement(
  env: CompoundEnv,
  userId: string,
): Promise<ReengagementCopy> {
  // AI opt-out — the email still sends, with the neutral copy.
  if (await isAiOptedOut(userId, env)) return REENGAGE_FALLBACK;

  try {
    const method = await resolveClientBudgetMethod(env, userId);
    if (method) {
      const cacheKey = `ai:reengage:m:${userId}:${currentWeekKey()}`;
      const cached = await env.KV_CACHE.get<ReengagementCopy>(cacheKey, "json");
      if (cached) return cached;
      const copy = await generatorsFor("re-engagement", method).reengagement(env, userId);
      await env.KV_CACHE.put(cacheKey, JSON.stringify(copy), { expirationTtl: 60 * 60 * 24 * 2 });
      return copy;
    }
  } catch (err) {
    if (!(err instanceof MethodNotImplementedError)) {
      log.error("reengagement_failed", { userId, err });
    }
  }
  return generateReengagementEmail(userId, env);
}
