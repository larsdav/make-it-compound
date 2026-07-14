/**
 * POST /api/feedback — thumbs up/down on AI surfaces (2026-07-14).
 *
 * The tuning loop for search/ask quality: without explicit feedback, every
 * threshold and prompt change is guesswork. Writes ONLY an Analytics Engine
 * metric (`feedback.<surface>`) — no D1 row, no PII beyond a truncated
 * free-text context (the query/question the verdict was about), and the
 * caller's user id is deliberately NOT recorded (we tune aggregate quality,
 * not individuals).
 *
 * Body: { surface: "txn_search"|"blog_answer"|"ask", verdict: "up"|"down",
 *         context?: string ≤200 }  →  { ok: true }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimit } from "@/lib/rate-limit";
import { writeMetric } from "@/lib/analytics/metric";
import { unauthorized, badRequest, rateLimited } from "@/lib/api-error";

const bodySchema = z.object({
  surface: z.enum(["txn_search", "blog_answer", "ask"]),
  verdict: z.enum(["up", "down"]),
  context: z.string().max(200).optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const rl = rateLimit(`feedback:${user.id}`, 30, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { surface, verdict, context } = parsed.data;

  const env = await getEnvAsync();
  writeMetric(env, `feedback.${surface}`, {
    value: 1,
    value2: verdict === "up" ? 1 : 0,
    label1: verdict,
    label2: context?.slice(0, 64) ?? "",
  });

  return NextResponse.json({ ok: true });
}
