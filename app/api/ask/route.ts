/**
 * POST /api/ask — "Ask Compound."
 *
 * Body: { question: string }. Two-step Workers-AI pipeline in lib/ai/ask.ts:
 * classify (Qwen3, KV-cached 1h, doubles as the off-topic gate) → fetch only
 * the named data slices (lib/ai/ask-data.ts) → answer (gpt-oss-120b) under a
 * strict observe-don't-advise system message. All in-network — the user's
 * financial data never leaves Cloudflare.
 *
 * Always returns 200 `{ answer: string }` once past validation/rate-limit —
 * every pipeline failure resolves to a fallback/redirect string. Stateless:
 * no history stored or sent, nothing persisted to D1.
 *
 * LOGGING HYGIENE: never log the raw question (classify cache keys are
 * sha256 hashes; lib/ai/ask.ts logs errors without the question text).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, rateLimited } from "@/lib/api-error";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { answerQuestion } from "@/lib/ai/ask";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import type { AskResponse } from "@/schemas/api/responses";

const BodySchema = z.object({ question: z.string().trim().min(1).max(500) }).strict();

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return apiError(400, "Question is required", {
      code:   "validation_error",
      issues: parsed.error.issues,
    });
  }

  const env = await getEnvAsync();

  // Compound Plus gate. Ask is a Plus-only feature (and AI-cost-bearing), so
  // base-tier users get a 402 the client turns into the upgrade wall. Checked
  // before the rate-limit + the paid Workers-AI call. Covers BOTH web and
  // mobile — they both POST here (no Server Action bypass).
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Ask Compound is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  // KV (cross-isolate) limiter so a bot can't get N× the cap by spreading
  // requests across edge locations — /api/ask drives a paid Workers-AI call.
  // Falls back to the per-isolate limiter where KV is unbound (dev/jest).
  const kvBinding = (env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;
  const rl = kvBinding
    ? await rateLimitKv(kvBinding, `ask:${user.id}`, 20, 60_000)
    : rateLimit(`ask:${user.id}`, 20, 60_000);
  if (!rl.allowed) return rateLimited(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000)));

  const [answer, methodCtx] = await Promise.all([
    answerQuestion(parsed.data.question, user.id, env),
    // Method badge (CLAUDE.md rule: AI-generated UI names the method the
    // output used). Best-effort — never blocks the answer.
    getMethodPageContext(env, user.id).catch(() => null),
  ]);
  const method = methodCtx ? framedMethod(methodCtx) : null;

  return NextResponse.json({
    answer,
    method,
    methodName: method ? BUDGET_METHOD_INFO[method].name : null,
  } satisfies AskResponse);
}
