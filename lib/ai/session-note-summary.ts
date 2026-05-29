/**
 * Workers AI session-note summarizer. Generates a 1-2 sentence recap of a
 * coach's full session note so the history list reads at a glance.
 *
 * Returns null on AI failure — caller leaves the summary column NULL and
 * the UI falls back to the first 120 chars of the note body.
 */

import type { Ai } from "@cloudflare/workers-types";
import { aiRunGatewayOpts } from "./gateway";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.session-note-summary" });

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export async function summarizeSessionNote(
  noteBody: string,
  ai:       Ai,
): Promise<string | null> {
  const trimmed = noteBody.trim();
  if (trimmed.length < 50) return null; // not worth summarizing

  const prompt = `Summarize the following financial coaching session note in 1-2 short sentences. Be specific and professional. No preamble, no markdown, no quotes.

Note:
${trimmed.slice(0, 4000)}`;

  try {
    const out = (await ai.run(MODEL, {
      messages:   [{ role: "user", content: prompt }],
      max_tokens: 120,
    }, aiRunGatewayOpts("session_note_summary", 0))) as { response?: string };
    const text = (out.response ?? "").trim().replace(/^["']|["']$/g, "");
    return text || null;
  } catch (err) {
    log.error("ai_run_failed", { model: MODEL, err });
    return null;
  }
}
