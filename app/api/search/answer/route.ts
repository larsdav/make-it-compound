/**
 * POST /api/search/answer — "ask the blog" (2026-07-14).
 *
 * RAG over the compound-content index: retrieve the best chunk snippets for
 * the question, answer STRICTLY from those excerpts with a small Workers-AI
 * model, and return the source posts for citation links. Grounded-only by
 * contract (the AI-copy rule: fact-based, no advice/hype beyond what the
 * published posts say) — the model must emit the NOT_COVERED sentinel when
 * the excerpts don't answer the question, which the route converts to
 * `answer: null` so the UI falls back to plain results.
 *
 * Public + unauthenticated (marketing surface), so the guards matter:
 *   • KV rate limit 10/min/IP (an LLM call per request).
 *   • 24h KV answer cache keyed on tier + normalized query.
 *   • withAiBudget breaker (feature `blog_answer`) → null answer, never 500.
 *   • Sources are filtered to content the caller's tier can read.
 *
 * Body: { query: string } → { answer: string|null, sources: [{title, slug}] }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createHash } from "node:crypto";
import { getEnvAsync } from "@/lib/cf-context";
import { searchContent } from "@/lib/ai/embeddings";
import { resolveContentTier } from "@/lib/search/content-tier";
import { withAiBudget } from "@/lib/ai/budget";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { writeMetric } from "@/lib/analytics/metric";
import { badRequest, rateLimited } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.search.answer" });

const ANSWER_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
const CACHE_TTL_SECONDS = 60 * 60 * 24;
const NOT_COVERED = "NOT_COVERED";

const bodySchema = z.object({ query: z.string().min(8).max(200) });

interface AnswerBody {
  answer: string | null;
  sources: Array<{ title: string; slug: string }>;
}

export async function POST(req: NextRequest) {
  const ip =
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const env = await getEnvAsync();
  const kv = env.KV_CACHE;
  const rl = kv
    ? await rateLimitKv(kv, `blog-answer:${ip}`, 10, 60_000)
    : rateLimit(`blog-answer:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const query = parsed.data.query.trim();

  const tier = await resolveContentTier(env);

  // 24h cache — marketing questions repeat, and each miss costs an
  // embedding + Vectorize query + LLM call.
  const cacheKey = `blog_answer:${tier}:${createHash("sha256").update(query.toLowerCase()).digest("hex")}`;
  if (kv) {
    const cached = await kv.get<AnswerBody>(cacheKey, "json").catch(() => null);
    if (cached) return NextResponse.json(cached);
  }

  const results = await searchContent(query, tier, env, 6);
  // Only content the caller can actually read may feed the answer, and only
  // chunked vectors carry snippets (legacy ones can't ground anything).
  const sources = results.filter((r) => !r.locked && r.snippet);

  let body: AnswerBody = { answer: null, sources: [] };
  if (sources.length > 0) {
    const excerpts = sources
      .map((s, i) => `[${i + 1}] "${s.title}"\n${s.snippet}`)
      .join("\n\n");
    const answer = await withAiBudget(
      env,
      "blog_answer",
      async () => {
        const res = (await env.AI.run(ANSWER_MODEL, {
          messages: [
            {
              role: "system",
              content:
                "You answer questions using ONLY the provided excerpts from Make It Compound's blog. " +
                "Plain text only, no markdown, at most 110 words, warm and factual. " +
                "Never invent numbers, products, or claims not in the excerpts. " +
                `If the excerpts do not answer the question, respond with exactly ${NOT_COVERED}.`,
            },
            { role: "user", content: `Question: ${query}\n\nExcerpts:\n${excerpts}` },
          ],
          max_tokens: 300,
          temperature: 0.1,
        })) as { response?: string };
        return res?.response?.trim() ?? "";
      },
      () => "",
    ).catch((err) => {
      log.warn("answer_failed", { err: String(err) });
      return "";
    });

    // Reject-guard: sentinel, empty, or runaway output → null answer (the
    // UI then shows plain results — never a degraded model artifact).
    const usable =
      answer.length > 0 &&
      answer.length < 1200 &&
      !answer.includes(NOT_COVERED) &&
      !/as an ai\b/i.test(answer);
    body = {
      answer: usable ? answer : null,
      sources: sources.map((s) => ({ title: s.title, slug: s.slug })),
    };
  }

  writeMetric(env, "marketing.blog_answer", {
    value: 1,
    value2: body.answer ? 1 : 0,
    label1: query.slice(0, 64),
  });

  if (kv && (body.answer || body.sources.length > 0)) {
    await kv.put(cacheKey, JSON.stringify(body), { expirationTtl: CACHE_TTL_SECONDS }).catch(() => undefined);
  }
  return NextResponse.json(body);
}
