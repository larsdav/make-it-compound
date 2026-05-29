/**
 * POST /api/chat/financial
 *
 * Natural-language Q&A over the authenticated user's own financial data.
 * Accepts a plain-text question; returns a plain-text answer + intent tag.
 *
 * Rate-limit: 20 questions / user / minute — keeps per-user AI cost bounded
 * without blocking legitimate use (most sessions have 3-5 questions).
 *
 * KV cache: keyed by (userId, normalized-question), 6-hour TTL.
 * Time-relative questions ("this week", "today") bypass the cache so the
 * answer always reflects the latest transactions.
 */

import { NextResponse }                 from "next/server";
import { getApiUser }                   from "@/lib/auth/api-user";
import { getEnvAsync }                  from "@/lib/cf-context";
import { unauthorized, rateLimited, badRequest, serverError } from "@/lib/api-error";
import { rateLimit }                    from "@/lib/rate-limit";
import { answerFinancialQuestion }      from "@/lib/ai/financial-qa";
import { sha256Hex }                    from "@/lib/crypto";

const CACHE_TTL_SEC = 6 * 60 * 60; // 6 h for stable questions

// Questions containing these words reference the present moment — don't
// serve a 6-hour-old answer for "how much did I spend today".
const RELATIVE_RE = /\b(today|yesterday|this week|this month|this year|right now|lately|recently)\b/i;

// AI chat disabled — uncomment FinancialChatCard + this handler to re-enable.
export async function POST(_req: Request): Promise<NextResponse> {
  return NextResponse.json({ error: "Not available" }, { status: 404 });
}
async function _POST(req: Request): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const rl = rateLimit(`financial-qa:${user.id}`, 20, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  let question: string;
  try {
    const body = (await req.json()) as { question?: unknown };
    question   = typeof body.question === "string" ? body.question.trim().slice(0, 200) : "";
  } catch {
    return badRequest("Invalid JSON body");
  }

  if (!question) return badRequest("question is required");

  const env        = await getEnvAsync();
  const normalized = question.toLowerCase();
  const isRelative = RELATIVE_RE.test(normalized);
  const cacheKey   = `financial-qa:${user.id}:${await sha256Hex(normalized)}`;

  // Cache read (skip for relative-time questions).
  if (!isRelative) {
    const cached = await env.KV_CACHE.get(cacheKey);
    if (cached) {
      try {
        return NextResponse.json(JSON.parse(cached));
      } catch { /* recompute on parse error */ }
    }
  }

  const result = await answerFinancialQuestion(question, user.id, env);
  if (!result) return serverError("Could not generate an answer");

  const payload = { answer: result.answer, intent: result.intent };

  // Cache write (skip for relative-time questions, unknown intent, and empty
  // results — caching a "no transactions found" answer would serve it for the
  // full 6h TTL even after the data syncs).
  if (!isRelative && result.intent !== "unknown" && result.cacheable !== false) {
    await env.KV_CACHE.put(cacheKey, JSON.stringify(payload), {
      expirationTtl: CACHE_TTL_SEC,
    });
  }

  return NextResponse.json(payload);
}
