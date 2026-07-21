/**
 * Workers AI personalized insight generator.
 *
 * Powers two surfaces:
 *   • Onboarding step 4 — first insight after Plaid sync (or income-only)
 *   • Dashboard <SpendingInsightCard /> — weekly recurring insight
 *
 * Output is one short paragraph (insight + action) tailored by the user's
 * stated "biggest stress" and recent spending. Returns null on AI failure —
 * caller renders a generic fallback line instead.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { BiggestStress } from "@/schemas/domain/lifecycle";
import { aiRunGatewayOpts } from "./gateway";
import { withAiBudget } from "./budget";
import { aiResponseText } from "./response-text";
import { isAiOptedOut } from "./opt-out";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.insights" });

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export type InsightType = "spending" | "savings" | "debt" | "wins" | "general";

export interface InsightInput {
  userId:                string;
  monthlyTakeHomeCents?: number | null;
  biggestStress?:        BiggestStress | null;
  /** Top category totals last 30 days — {category: dollars}. May be empty. */
  topCategories?:        Array<{ category: string; dollars: number }>;
  /** Online-vs-in-store spend split last 30 days, dollars (Plaid
   *  payment_channel, migration 0140). Omitted entirely when there's no
   *  channel data yet (manual-only accounts, pre-migration syncs) rather
   *  than a misleading $0/$0 pair. */
  channelBreakdown?:     { onlineDollars: number; inStoreDollars: number };
  /** Tone hint: "onboarding" = warmer, "weekly" = check-in style. */
  variant:               "onboarding" | "weekly";
}

export interface InsightResult {
  insight:     string;
  insightType: InsightType;
}

function stressToType(s: BiggestStress | null | undefined): InsightType {
  switch (s) {
    case "credit_card_debt":   return "debt";
    case "no_emergency_fund":  return "savings";
    case "not_enough_month":   return "spending";
    case "partner_conflict":   return "general";
    case "just_curious":       return "spending";
    default:                   return "general";
  }
}

function buildPrompt(input: InsightInput): string {
  const income = input.monthlyTakeHomeCents
    ? `$${Math.round(input.monthlyTakeHomeCents / 100).toLocaleString()}/month`
    : "unknown";
  const topCats = (input.topCategories ?? []).slice(0, 5)
    .map((c) => `${c.category}: $${Math.round(c.dollars)}`)
    .join(", ") || "no transaction data yet";
  const channelLine = input.channelBreakdown
    ? `\n- Online vs. in-store: $${Math.round(input.channelBreakdown.onlineDollars)} online, $${Math.round(input.channelBreakdown.inStoreDollars)} in-store`
    : "";

  const stressBlurb: Record<BiggestStress, string> = {
    not_enough_month:  "you feel like there's not enough month at the end of the money",
    credit_card_debt:  "you're carrying credit card debt you want to pay down",
    no_emergency_fund: "you don't yet have an emergency fund",
    partner_conflict:  "you and your partner argue about money",
    just_curious:      "you just want to see where the money is going",
  };
  const stressLine = input.biggestStress
    ? `Your biggest stress: ${stressBlurb[input.biggestStress]}.`
    : "";

  const tone = input.variant === "onboarding"
    ? "This is your first session — be warm and motivating."
    : "This is your weekly check-in — be direct and practical.";

  return `You are a friendly financial data observer speaking directly to the user. Write TWO observation sentences (no markdown, no bullets, no preamble): the first notes a specific pattern in your spending with a number, the second adds context or a related trend. Address the user in the second person ("you"/"your") — never refer to them in the third person ("they"/"their"). Be specific with numbers. Be encouraging but never give financial advice, recommendations, or tell you what to do — only observe what the data shows.

User context:
- Monthly take-home: ${income}
- Top spending last 30 days: ${topCats}${channelLine}
${stressLine}

${tone}`;
}

export async function generateInsight(
  input: InsightInput,
  env:   CompoundEnv,
): Promise<InsightResult | null> {
  // AI opt-out — null makes the caller render the templated fallbackInsight.
  if (await isAiOptedOut(input.userId, env)) return null;

  // No spending data (brand-new user, or nothing in the last 30 days). The
  // prompt instructs the model to cite a specific number, so with empty input
  // it FABRICATES spending figures that read like real data (the "numbers
  // that aren't mine" bug). Return null so the caller renders the honest,
  // deterministic fallbackInsight instead.
  if ((input.topCategories?.length ?? 0) === 0) return null;

  try {
    // Global AI-budget guard — returns null (caller renders the templated
    // fallbackInsight) without calling the model when the daily cap is hit.
    const out = await withAiBudget(
      env,
      "insights",
      () => env.AI.run(MODEL, {
        messages: [{ role: "user", content: buildPrompt(input) }],
        max_tokens: 160,
      }, aiRunGatewayOpts("insights", 60 * 60 * 24 * 7)) as Promise<{ response?: unknown }>,
      () => ({ response: "" }),
    );

    const text = aiResponseText(out).trim();
    if (!text) return null;

    return { insight: text, insightType: stressToType(input.biggestStress) };
  } catch (err) {
    log.error("generation_failed", { userId: input.userId, model: MODEL, variant: input.variant, err });
    return null;
  }
}

/**
 * Fallback insight when AI fails or no data is available yet. Keeps the
 * UX honest — never a blank screen.
 */
export function fallbackInsight(stress: BiggestStress | null | undefined): InsightResult {
  const text: Record<BiggestStress, string> = {
    not_enough_month:  "The first month is about getting visibility — once your transactions roll in, you'll see exactly where every dollar goes. From there we can start tightening the leaky spots together.",
    credit_card_debt:  "Paying down credit card debt is a guaranteed return — every extra dollar saves you 18-25% in interest. We'll find that extra dollar this month.",
    no_emergency_fund: "A starter $1,000 emergency fund changes everything — it stops one bad month from becoming a debt spiral. We'll get you there over the next few weeks.",
    partner_conflict:  "Most money fights stop the moment both people see the same picture. That's exactly what Compound gives you — start with the household share link in settings.",
    just_curious:      "Knowing where the money goes is step one. Next month you'll have a full picture and the start of real patterns to act on.",
  };
  return {
    insight: text[stress ?? "just_curious"],
    insightType: stressToType(stress),
  };
}
