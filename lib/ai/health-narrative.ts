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
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.health-narrative" });

// One short sentence — cheap. 3b is plenty for this; the 8b-fast model the
// cron used was overkill for a single templated sentence.
const MODEL = "@cf/meta/llama-3.2-3b-instruct";

/** The weakest sub-score area, used to focus the narrative. */
function weakestArea(c: ScoreComponents): string {
  const areas: Array<[keyof ScoreComponents, string]> = [
    ["spendingVsBudget", "spending ran over budget"],
    ["savingsRate", "not much was left to save"],
    ["categoryConsistency", "a few categories slipped over"],
    ["engagement", "they were quiet in the app"],
  ];
  const worst = areas.reduce((min, a) => (c[a[0]] < c[min[0]] ? a : min), areas[0]!);
  return worst[1];
}

/**
 * Generate the one-sentence narrative for a score. Returns the deterministic
 * fallback (never throws) if the AI call fails — callers can store whatever
 * comes back.
 */
export async function generateHealthNarrative(
  env: CompoundEnv,
  score: number,
  components: ScoreComponents,
): Promise<string> {
  const band = narrativeBand(score);
  const tone: Record<typeof band, string> = {
    excellent: "celebratory and brief",
    solid:     "encouraging but honest",
    mixed:     "balanced, mention the wins first",
    tough:     "kind, not preachy — frame next week as the move",
  };
  const focus = band === "excellent" ? "none" : weakestArea(components);
  const prompt = `You are a friendly financial coach. Write ONE sentence (no markdown, no preamble, no bullets) summarizing this user's week. Score: ${score}/100. Tone: ${tone[band]}. Area to gently note: ${focus}.`;

  try {
    // Global AI-budget guard — serves the deterministic fallback without a
    // model call when the daily cap is hit.
    const out = await withAiBudget(
      env,
      "health_narrative",
      () => env.AI.run(MODEL, {
        messages:   [{ role: "user", content: prompt }],
        max_tokens: 100,
      }, aiRunGatewayOpts("health_narrative", 0)) as Promise<{ response?: string }>,
      () => ({ response: fallbackNarrative(score) }),
    );
    const text = (out.response ?? "").trim();
    return text || fallbackNarrative(score);
  } catch (err) {
    log.error("generation_failed", { score, err });
    return fallbackNarrative(score);
  }
}
