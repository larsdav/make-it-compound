/**
 * Shared session-prep engine: every method's session-prep generator supplies
 * a method-specific setup block + output-style block; this core does the
 * common work — current-month spend lines, the coach's last session note,
 * the reasoning-model call, and tolerant JSON parsing into the
 * method-agnostic SessionPrepData shape.
 *
 * Model: AI_MODELS.reasoning via Workers AI through the AI Gateway, behind
 * the global spend circuit breaker (unchanged from the Sprint 1 prep).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { listSessionNotes } from "@/lib/coach/session-notes";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { withAiBudget } from "@/lib/ai/budget";
import { AI_MODELS } from "@/lib/ai/models";
import { sessionPrepDataSchema, type SessionPrepArgs, type SessionPrepData } from "@/lib/ai/summaries/shared/types";
import { extractJsonObject, gatherSpendLines, monthStartUtc } from "@/lib/ai/summaries/shared/prompt-helpers";

/** gpt-oss answers in the OpenAI chat-completions shape. */
type ReasoningModelOutput = {
  choices?: Array<{ message?: { content?: string | null } }>;
};

export interface SessionPrepBlocks {
  /** "Budget setup:" prompt section — the method's own framing of the
   *  client's plan (bucket totals, category list, percentage targets…). */
  setupBlock: string;
  /** Output-style instructions — how this method frames headline/points/
   *  questions, INCLUDING negative examples so the model doesn't borrow
   *  another method's vocabulary. */
  styleBlock: string;
}

export async function runSessionPrep(
  env: CompoundEnv,
  args: SessionPrepArgs,
  blocks: SessionPrepBlocks,
): Promise<SessionPrepData | null> {
  const monthStart = monthStartUtc();

  const [spendLines, notes] = await Promise.all([
    gatherSpendLines(env, args.clientId, monthStart),
    listSessionNotes(args.coachId, args.clientId, { limit: 1 }),
  ]);

  const lastNote = notes[0]
    ? `Last session (${notes[0].session_date}): ${notes[0].note.slice(0, 800)}`
    : "This is the first session — no prior notes.";

  const prompt = `You are preparing a financial coach for an upcoming session with their client. Ground every item in a concrete detail from the data below — never generic advice.

Client's current-month spending by category:
${spendLines}

${blocks.setupBlock}

${lastNote}

${blocks.styleBlock}

Respond with ONLY a JSON object, no markdown, in exactly this shape:
{"headline": "<one-sentence summary of the client's month>", "talkingPoints": ["<3-4 specific discussion items>"], "suggestedQuestions": ["<3 open-ended coaching questions>"], "wins": ["<1-3 genuine wins worth celebrating, or [] if none>"]}`;

  const out = await withAiBudget(
    env,
    "session_prep",
    () => env.AI.run(AI_MODELS.reasoning, {
      messages:   [{ role: "user", content: prompt }],
      // Reasoning tokens count against max_tokens (same failure mode as the
      // session brief) — 1536 covers reasoning + the full JSON object.
      max_tokens: 1536,
    }, aiRunGatewayOpts("session_prep", 0)) as Promise<ReasoningModelOutput>,
    () => ({ choices: [] }),
  );

  const text = (out.choices?.[0]?.message?.content ?? "").trim();
  const raw = extractJsonObject(text);
  if (raw === null) return null;
  const parsed = sessionPrepDataSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
