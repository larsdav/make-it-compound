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
 * Driven by the score band (tone) + which sub-score is weakest (focus), so it
 * stays specific without needing the raw category names the cron had in hand.
 * Falls back to the deterministic `fallbackNarrative` on any AI failure.
 */

import { narrativeBand, fallbackNarrative, type ScoreComponents } from "@/lib/health-score";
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

/** The weakest sub-score area, framed as an opportunity (not a failing). */
function weakestArea(c: ScoreComponents): string {
  const areas: Array<[keyof ScoreComponents, string]> = [
    ["spendingVsBudget", "staying a little closer to budget"],
    ["savingsRate", "setting a bit more aside"],
    ["categoryConsistency", "tightening up one or two categories"],
    ["engagement", "checking in a little more often"],
  ];
  const worst = areas.reduce((min, a) => (c[a[0]] < c[min[0]] ? a : min), areas[0]!);
  return worst[1];
}

/** The strongest sub-score area, used to open the narrative on a win. */
function strongestArea(c: ScoreComponents): string {
  const areas: Array<[keyof ScoreComponents, string]> = [
    ["spendingVsBudget", "you kept spending close to budget"],
    ["savingsRate", "you saved a healthy share of your income"],
    ["categoryConsistency", "you held the line in your top categories"],
    ["engagement", "you stayed engaged and on top of things"],
  ];
  const best = areas.reduce((max, a) => (c[a[0]] > c[max[0]] ? a : max), areas[0]!);
  return best[1];
}

/**
 * Generate the one-sentence narrative for a score. Returns the deterministic
 * fallback (never throws) if the AI call fails — callers can store whatever
 * comes back.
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
  components: ScoreComponents,
): Promise<string> {
  if (await isAiOptedOut(userId, env)) {
    return fallbackNarrative(score);
  }
  const band = narrativeBand(score);
  const tone: Record<typeof band, string> = {
    excellent: "celebratory and brief",
    solid:     "warm and encouraging — this is a good week",
    mixed:     "upbeat and supportive — lead with what went well",
    tough:     "kind and motivating — frame next week as an opportunity, never scold",
  };
  const strength = strongestArea(components);
  // Only the lower bands get an optional forward-looking nudge, and even then
  // it's framed as an opportunity rather than a criticism.
  const focus = band === "excellent" || band === "solid" ? "none" : weakestArea(components);
  const nudge =
    focus === "none"
      ? "Do not mention anything negative — keep it entirely positive."
      : `You may add one gentle, optional, forward-looking nudge about ${focus}, framed as an easy win for next week (never as a criticism).`;
  const prompt = `You are a warm, encouraging financial coach speaking directly to the user. Write ONE sentence (no markdown, no preamble, no bullets) summarizing your week. Address the user in the second person ("you"/"your") — never the third person ("they"/"their"). Score: ${score}/100. Tone: ${tone[band]}. Open by celebrating this strength: ${strength}. ${nudge}`;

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
    return text || fallbackNarrative(score);
  } catch (err) {
    log.error("generation_failed", { score, err });
    return fallbackNarrative(score);
  }
}
