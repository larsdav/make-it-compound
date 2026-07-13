/**
 * Lazy Budget Health Score narrative generator.
 *
 * The weekly-score cron writes the numeric score + sub-score components for
 * every eligible user, but NOT the AI narrative — generating a sentence for
 * every scored user every Monday is the bulk of the cron's AI cost, and most
 * users never open the dashboard that week. Instead the narrative is produced
 * on first read of `/api/health-score/latest` (see that route) and persisted
 * back to the row, so the AI call only fires for users who actually look.
 *
 * INFORMATIONAL ONLY + FACTS-GROUNDED ONLY (2026-07-13): the sentence states
 * what happened, grounded in the row's persisted ScoreExplanation (real
 * dollars, biggest purchases) — rows WITHOUT an explanation get the
 * deterministic fallback with no model call at all (a facts-free prompt made
 * the model invent dollar figures) — and must contain no advice, no nudges,
 * and no hype. The previous celebrate-a-strength prompt made a 3b model write "you
 * crushed it" over a score of 47 and append unsolicited spending tips; a
 * post-generation guard now rejects advice/hype wording and serves the
 * deterministic fallback instead. Falls back likewise on any AI failure.
 */

import { narrativeBand, fallbackNarrative, type ScoreExplanation } from "@/lib/health-score";
import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { withAiBudget } from "./budget";
import { aiResponseText } from "./response-text";
import { isAiOptedOut } from "./opt-out";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.health-narrative" });

// One short sentence — cheap. 3b is plenty for this; the 8b-fast model the
// cron used was overkill for a single templated sentence.
const MODEL = "@cf/meta/llama-3.2-3b-instruct";

/** Output guard: the narrative is informational, so advice framings and hype
 *  superlatives are rejected regardless of band (a small model drifts into
 *  both). Exported for tests. */
export const NARRATIVE_REJECT = /\b(try|consider|aim to|should|why not|cut(ting)? back|shave|crushed|amazing|incredible|awesome|perfect|nailed it|killing it|keep it up|keep it rolling|proud(er)?)\b/i;

function dollars(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

/** Real facts from the persisted explanation, phrased for the prompt. */
function factsFor(e: ScoreExplanation): string {
  const period = e.basis === "month_to_date" ? "So far this month" : "Last month";
  const facts: string[] = [];
  if (e.budgetCents > 0) {
    const pct = Math.round(((e.spentCents - e.budgetCents) / e.budgetCents) * 100);
    facts.push(`${period} the user spent ${dollars(e.spentCents)} of a ${dollars(e.budgetCents)} plan (${pct > 0 ? `${pct}% over` : "within plan"}).`);
  } else {
    facts.push(`${period} the user spent ${dollars(e.spentCents)}.`);
  }
  if (e.savingsRatePct !== null) facts.push(`Savings rate: ${e.savingsRatePct}%.`);
  const top = e.topTransactions[0];
  if (top) facts.push(`Largest purchase: ${top.label}, ${dollars(top.amountCents)}${top.categoryName ? ` (${top.categoryName})` : ""}.`);
  return facts.join(" ");
}

/**
 * Generate the one-sentence narrative for a score. Returns the deterministic
 * fallback (never throws) if the AI call fails or the output violates the
 * informational-only guard — callers can store whatever comes back.
 *
 * `userId` is the OWNER of the score row (a household member may be the
 * viewer). Self-contained AI opt-out check (defense-in-depth): the one
 * caller (/api/health-score/latest) already gates on isAiOptedOut, but every
 * summary entry point checks internally too, so a future caller can't
 * silently route an opted-out user's budget-derived data through a model.
 */
export async function generateHealthNarrative(
  env: CompoundEnv,
  userId: string,
  score: number,
  explanation?: ScoreExplanation | null,
): Promise<string> {
  // FACTS-GROUNDED ONLY (2026-07-13): a score row without a persisted
  // explanation (pre-explanation rows) gets the deterministic band sentence,
  // never a model call — prompted to "include figures in dollars" with no
  // dollar facts available, the model INVENTED "$1,200 engagement savings"
  // and a "$1,500 shortfall" for a real user. No facts → no generation.
  if (!explanation) return fallbackNarrative(score);
  if (await isAiOptedOut(userId, env)) {
    return fallbackNarrative(score);
  }
  const band = narrativeBand(score);
  const period = explanation.basis === "month_to_date" ? "so far this month" : "last month";
  const grounding = factsFor(explanation);
  const prompt =
    `Write ONE plain-English sentence for a personal-finance dashboard summarizing the user's budget health ${period}. ` +
    `STRICTLY INFORMATIONAL: state what happened, in the second person ("you"/"your"). ` +
    `No advice, no suggestions, no imperatives, no praise or hype words, no exclamation marks — just the facts, plainly and kindly. ` +
    `The sentence must be consistent with the overall score: ${score}/100 (${band}). ` +
    `Facts: ${grounding} Include the one or two most important figures, using ONLY numbers that appear in the facts above — never invent or estimate a figure.`;

  try {
    // Global AI-budget guard — serves the deterministic fallback without a
    // model call when the daily cap is hit.
    const out = await withAiBudget(
      env,
      "health_narrative",
      () => env.AI.run(MODEL, {
        messages:   [{ role: "user", content: prompt }],
        max_tokens: 100,
      }, aiRunGatewayOpts("health_narrative", 0)) as Promise<{ response?: unknown }>,
      () => ({ response: fallbackNarrative(score) }),
    );
    const text = aiResponseText(out).trim();
    if (!text) return fallbackNarrative(score);
    if (NARRATIVE_REJECT.test(text)) {
      log.warn("narrative_rejected", { score, text });
      return fallbackNarrative(score);
    }
    return text;
  } catch (err) {
    log.error("generation_failed", { score, err });
    return fallbackNarrative(score);
  }
}
