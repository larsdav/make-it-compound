/**
 * Workers AI narrative for "Low balance" weeks on /app/forecast.
 *
 * Given a week where projected running balance dips below zero, produce a
 * one-sentence explanation a user can act on ("Your rent + auto insurance
 * land the same week — consider moving the gym payment to Wk 4").
 *
 * KV-cached per (user, week-start, bill-fingerprint) so repeat dashboard
 * views don't regenerate. Falls back to a deterministic line on failure.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { withAiBudget } from "./budget";
import { aiResponseText } from "./response-text";
import { isAiOptedOut } from "./opt-out";

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
const TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface ForecastWeekContext {
  weekStartDate: string; // YYYY-MM-DD (Monday)
  startBalanceCents: number;
  endBalanceCents:   number;
  bills: Array<{ merchant: string; cents: number }>;
}

function fingerprint(ctx: ForecastWeekContext): string {
  const billPart = ctx.bills.map((b) => `${b.merchant}:${b.cents}`).join("|");
  return `${ctx.endBalanceCents}#${billPart}`;
}

function fallback(ctx: ForecastWeekContext): string {
  const total = ctx.bills.reduce((s, b) => s + b.cents, 0);
  const dollars = Math.round(total / 100);
  return `This week stacks ${ctx.bills.length} recurring charges totaling $${dollars} against a tight balance.`;
}

export async function narrateForecastWeek(
  userId: string,
  ctx: ForecastWeekContext,
  env: CompoundEnv,
): Promise<string> {
  // AI opt-out — the forecast still renders, with the deterministic line.
  if (await isAiOptedOut(userId, env)) return fallback(ctx);

  const cacheKey = `ai:forecast:${userId}:${ctx.weekStartDate}:${fingerprint(ctx)}`;
  const cached = await env.KV_CACHE.get(cacheKey);
  if (cached) return cached;

  const billsLine = ctx.bills
    .slice(0, 6)
    .map((b) => `${b.merchant} ($${Math.round(b.cents / 100)})`)
    .join(", ");

  const prompt =
`A user's projected checking balance dips to $${Math.round(ctx.endBalanceCents / 100)} the week of ${ctx.weekStartDate}. Bills hitting that week: ${billsLine}. In ONE sentence (no markdown, no bullets, no preamble), explain what is causing the squeeze — observe the pattern, do not give financial advice or tell them what to do. Be kind, not alarmist.`;

  try {
    const out = await withAiBudget(
      env,
      "forecast_narrative",
      () => env.AI.run(MODEL, {
        messages:   [{ role: "user", content: prompt }],
        max_tokens: 80,
      }, aiRunGatewayOpts("forecast_narrative", 60 * 60 * 24 * 7)) as Promise<{ response?: unknown }>,
      () => ({ response: fallback(ctx) }),
    );
    const text = aiResponseText(out).trim();
    const result = text || fallback(ctx);
    await env.KV_CACHE.put(cacheKey, result, { expirationTtl: TTL_SECONDS });
    return result;
  } catch {
    return fallback(ctx);
  }
}
