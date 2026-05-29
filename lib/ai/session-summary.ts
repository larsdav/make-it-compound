/**
 * Workers AI session-note summarization for coaches.
 *
 * Flow: coach writes/saves a session note → caller passes the plaintext
 * here → this function returns a 3–5 sentence summary as plaintext → the
 * caller encrypts BOTH the note and the summary with the same AES-256-GCM
 * key before writing to compound-sessions.session_notes.
 *
 * The plaintext never persists. The summary is only visible to the
 * owning coach (admin can't see it — privacy boundary).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.session-summary" });

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export async function summarizeSessionNote(
  noteText: string,
  env: CompoundEnv,
): Promise<string | null> {
  const trimmed = noteText.trim();
  if (!trimmed || trimmed.length < 50) return null; // not worth summarising tiny notes

  const prompt =
`You are a financial coach's assistant. Summarize the following session note in 3-5 sentences. Focus on: key financial concerns discussed, decisions made, and next steps. Be clinical and professional. No bullet points.

Session note:
${trimmed.slice(0, 8000)}

Summary:`;

  try {
    const out = (await env.AI.run(MODEL, {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 200,
    }, aiRunGatewayOpts("session_summary", 0))) as { response?: string };
    const summary = (out.response ?? "").trim();
    return summary || null;
  } catch (err) {
    log.error("ai_run_failed", { model: MODEL, err });
    return null;
  }
}
