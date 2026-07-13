/**
 * Session-note summary — Workers AI recap of a coach's own session note.
 *
 * Takes already-DECRYPTED note text (the caller owns the decrypt via
 * lib/coach/session-notes) and produces a 2-3 sentence first-person recap
 * the coach skims before the next meeting. Runs on env.AI — in-network,
 * the note text never leaves Cloudflare. Returns null on any failure or
 * budget exhaustion; callers treat null as "no summary" and degrade
 * silently. Never throws.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { AI_MODELS } from "./models";
import { aiRunGatewayOpts } from "./gateway";
import { withAiBudget } from "./budget";
import { aiResponseText } from "./response-text";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.note-summary" });

const MODEL = AI_MODELS.summarize;

function buildPrompt(note: string): string {
  return `You are a financial coach reviewing your own session notes before your next meeting with this client. Summarize the key points in 2-3 sentences: what the client is working on, their emotional state around money if the notes show it, and any open action items or commitments. Be specific — use details from the notes, not generalities. Write in first person as the coach recalling the session. No markdown, no bullets, no preamble.

Session notes:
${note}`;
}

export async function generateNoteSummary(
  note: string,
  env: CompoundEnv,
): Promise<string | null> {
  const trimmed = note.trim();
  if (!trimmed) return null;

  try {
    // Global AI-budget guard — returns null (caller renders no summary)
    // without calling the model when the daily cap is hit. Gateway cache is
    // disabled (ttl 0): the response is KV-cached per (coach, note) at the
    // route, and note bodies vary on every call anyway.
    const out = await withAiBudget(
      env,
      "note_summary",
      () => env.AI.run(MODEL, {
        messages:   [{ role: "user", content: buildPrompt(trimmed) }],
        max_tokens: 200,
      }, aiRunGatewayOpts("note_summary", 0)) as Promise<{ response?: unknown }>,
      () => null,
    );
    if (out === null) return null;

    const text = aiResponseText(out).trim();
    return text || null;
  } catch (err) {
    log.error("generation_failed", { model: MODEL, err });
    return null;
  }
}
