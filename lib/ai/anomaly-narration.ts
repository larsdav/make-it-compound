/**
 * Workers AI anomaly narration.
 *
 * Turns a raw anomaly signal ("Entertainment up 47%") into a user-friendly
 * one-sentence alert ("You've spent a bit more on Entertainment than usual
 * this month — worth a quick look."). Used by the in-app notification path
 * + the alert email.
 *
 * Falls back to a deterministic templated message on AI failure so the
 * alert always lands with SOMETHING readable.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { withAiBudget } from "./budget";

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export interface AnomalyContext {
  category: string;
  percentAbove: number;
  currentSpend: number; // cents
  averageSpend: number; // cents
}

export async function narrateAnomaly(
  ctx: AnomalyContext,
  env: CompoundEnv,
): Promise<string> {
  const cur = (ctx.currentSpend / 100).toFixed(0);
  const avg = (ctx.averageSpend / 100).toFixed(0);

  const fallback =
    `${ctx.category} spending is ${ctx.percentAbove}% above your 3-month average this month ($${cur} vs $${avg} avg).`;

  try {
    const prompt =
`Your spending in ${ctx.category} is ${ctx.percentAbove}% above your 3-month average this month ($${cur} vs $${avg} avg). In one sentence, write a friendly in-app alert that describes what the data shows, addressing the user directly in the second person ("you"/"your") — never the third person ("they"/"their"). Do not be alarmist. Do not give advice, recommendations, or tell you what to do. No emoji.`;

    const out = await withAiBudget(
      env,
      "anomaly_narration",
      () => env.AI.run(MODEL, {
        messages: [{ role: "user", content: prompt }],
        max_tokens: 60,
      }, aiRunGatewayOpts("anomaly_narration", 60 * 60 * 24 * 7)) as Promise<{ response?: string }>,
      () => ({ response: fallback }),
    );
    const text = (out.response ?? "").trim();
    return text || fallback;
  } catch {
    return fallback;
  }
}
