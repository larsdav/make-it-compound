/**
 * Bulk cohort email — AI personalizes the coach's base template per
 * recipient using each client's cohort signal, then dispatches via
 * Resend through the existing trackedSend helper.
 *
 *   • Hard cap: 30 recipients per send (BULK_SEND_MAX_RECIPIENTS).
 *   • AI is bounded — each personalization is one Gemma 4 26B
 *     (AI_MODELS.summarize) call capped at 280 tokens, ~1–2s typical,
 *     8s per-call timeout. Calls run in chunks of 5 in parallel, so the
 *     worst case (every call hitting the timeout) is 6 chunks × 8s ≈ 48s
 *     WALL time — but the wait is network I/O, not CPU, so the 30s worker
 *     CPU budget is untouched; a typical 30-recipient batch finishes in
 *     ~10–15s wall. Every call also runs under the global daily AI-call
 *     breaker (withAiBudget) so a 30-way fan-out can't blow past the cap.
 *   • Falls back to the literal template if AI fails for a recipient —
 *     never blocks a send because one personalization call timed out.
 */

import type { Ai } from "@cloudflare/workers-types";
import { trackedSend, htmlToText } from "@/lib/email";
import { createAdminClient } from "@/lib/auth/admin";
import { escapeHtml } from "@/lib/html";
import type { CohortMember } from "@/lib/coach/cohorts";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { aiResponseText } from "@/lib/ai/response-text";
import { AI_MODELS } from "@/lib/ai/models";
import { withAiBudget } from "@/lib/ai/budget";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import type { CompoundEnv } from "@/lib/db/env";

export const BULK_SEND_MAX_RECIPIENTS = 30;
export const BULK_TEMPLATE_MAX_LENGTH = 2_000;
// This copy goes out under the coach's name — worth the bigger summarize
// model over the 8B default. Volume is bounded (≤30 recipients, 1 send/day).
const AI_MODEL = AI_MODELS.summarize;

export interface BulkSendInput {
  coachName:      string;
  subject:        string;
  baseTemplate:   string;        // coach's draft — supports {{name}} substitution
  personalize:    boolean;       // true → AI rewrite; false → literal template + {{name}} substitution
  recipients:     CohortMember[];
  ai:             Ai;
  siteUrl:        string;
  /** Worker env carrying KV_CACHE for the global AI budget breaker
   *  (withAiBudget). Absent in unit tests — the breaker fails open. */
  env?:           unknown;
}

export interface BulkSendResult {
  attempted: number;
  sent:      number;
  failed:    Array<{ clientId: string; reason: string }>;
}

interface PreparedBody {
  greeting: string;
  body:     string;
}

/**
 * Build the per-recipient body. When personalize=false, only substitutes
 * {{name}} into the literal template. When true, asks the AI for a
 * brief, warm version that incorporates the cohort signal.
 */
export async function preparePerRecipient(
  member: CohortMember,
  coachName: string,
  baseTemplate: string,
  ai: Ai,
  personalize: boolean,
  env?: unknown,
): Promise<PreparedBody> {
  const firstName = (member.fullName ?? "there").split(/\s+/)[0] ?? "there";
  const greeting = `Hey ${firstName}`;
  const literal = baseTemplate.replace(/\{\{\s*name\s*\}\}/g, firstName);

  if (!personalize) return { greeting, body: literal };

  // AI opt-out gates on the CLIENT whose cohort signal would enter the
  // prompt — they still get the email, with the coach's literal template.
  if (env && (await isAiOptedOut(member.clientId, env as CompoundEnv))) {
    return { greeting, body: literal };
  }

  const prompt = `You are helping a financial coach personalize a short check-in email.

COACH NAME: ${coachName}
CLIENT NAME: ${firstName}
CLIENT CONTEXT: ${member.signal}

COACH'S BASE MESSAGE:
"""
${literal}
"""

Rewrite the base message as 2-3 short paragraphs that:
- Open with the coach's voice (warm, professional, conversational).
- Reference the CLIENT CONTEXT naturally — one sentence max, no jargon.
- Preserve the coach's intent and any specific asks.
- End with one concrete next step.
- Do NOT include a greeting (the email already has "Hey ${firstName}").
- Plain text only, no markdown, no HTML.

Output ONLY the rewritten paragraphs.`;

  // Bound the AI call so one slow request can't stall the whole batch.
  // 8s (was 5s on the 8B model): Gemma 4 26B is heavier and a ~280-token
  // completion lands in ~1–2s typical but can stretch past 5s under load —
  // a tighter timeout would dump healthy responses onto the fallback path.
  // Falls back to the literal template on timeout — same fallback path the
  // catch branch uses for any other failure or budget exhaustion.
  const AI_TIMEOUT_MS = 8000;
  try {
    // `?? {}`: withAiBudget's metric write dereferences env — a bare
    // undefined (unit tests) throws instead of failing open.
    const out = await withAiBudget(
      env ?? {},
      "coach_bulk_email",
      () => {
        const aiCall = ai.run(AI_MODEL, {
          messages:   [{ role: "user", content: prompt }],
          max_tokens: 280,
        }, aiRunGatewayOpts("coach_bulk_email", 0)) as Promise<{ response?: unknown }>;
        return Promise.race([
          aiCall,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("ai_timeout")), AI_TIMEOUT_MS),
          ),
        ]);
      },
      () => null,
    );
    if (out === null) return { greeting, body: literal };
    const text = aiResponseText(out).trim();
    if (!text || text.length < 20) return { greeting, body: literal };
    return { greeting, body: text };
  } catch {
    return { greeting, body: literal };
  }
}

function renderHtml(input: {
  greeting:   string;
  body:       string;
  coachName:  string;
  siteUrl:    string;
  personalize: boolean;
}): string {
  const paragraphs = input.body
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${escapeHtml(p.trim())}</p>`)
    .join("");
  return `<!DOCTYPE html><html><body style="font-family:sans-serif;background:#FBFAF4;margin:0;padding:32px 16px">
  <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.06)">
    <div style="background:#0E5A41;padding:20px 28px"><span style="font-size:16px;font-weight:700;color:#fff">Make It <span style="color:#D9952B">Compound</span></span></div>
    <div style="padding:24px 28px">
      <h1 style="margin:0 0 16px;font-size:18px;color:#11281F">${escapeHtml(input.greeting)},</h1>
      ${paragraphs}
      <p style="margin:24px 0 0;font-size:13px;color:#A8B5AF;line-height:1.5">
        Sent by ${escapeHtml(input.coachName)} via Compound.${input.personalize ? " This message was drafted with AI assistance." : ""}
        <a href="${input.siteUrl}/app/settings/notifications" style="color:#A8B5AF;text-decoration:underline">Manage notifications</a>
      </p>
    </div>
  </div>
</body></html>`;
}

export async function sendBulkCohortEmail(input: BulkSendInput): Promise<BulkSendResult> {
  const recipients = input.recipients.slice(0, BULK_SEND_MAX_RECIPIENTS);
  const result: BulkSendResult = { attempted: recipients.length, sent: 0, failed: [] };

  // Resolve emails via Supabase admin in parallel. Failures here drop
  // the recipient from this batch with a clear reason.
  const admin = createAdminClient();
  const emails: Array<{ member: CohortMember; email: string | null }> = await Promise.all(
    recipients.map(async (m) => {
      try {
        const r = await admin.auth.admin.getUserById(m.clientId);
        return { member: m, email: r.data?.user?.email ?? null };
      } catch {
        return { member: m, email: null };
      }
    }),
  );

  // Process recipients in bounded-concurrency chunks. The previous serial
  // loop did one personalize + Resend send per recipient back-to-back and
  // at 30 recipients was unacceptably slow, with no resume on partial
  // failure. A chunk of 5 keeps per-recipient ordering loose but
  // predictable; on Gemma 4 26B (~1–2s per personalize, 8s timeout) a
  // full 30-recipient batch is ~10–15s wall typical, ≈48s worst case if
  // every call times out — all of it network wait, not worker CPU.
  const CHUNK = 5;
  for (let i = 0; i < emails.length; i += CHUNK) {
    const slice = emails.slice(i, i + CHUNK);
    const outcomes = await Promise.all(slice.map(async ({ member, email }) => {
      if (!email) {
        return { ok: false as const, clientId: member.clientId, reason: "email unavailable" };
      }
      try {
        const prepared = await preparePerRecipient(
          member, input.coachName, input.baseTemplate, input.ai, input.personalize, input.env,
        );
        const html = renderHtml({
          greeting:    prepared.greeting,
          body:        prepared.body,
          coachName:   input.coachName,
          siteUrl:     input.siteUrl,
          personalize: input.personalize,
        });
        await trackedSend({
          to:      email,
          subject: input.subject,
          html,
          text:    htmlToText(html),
          headers: { "X-MIC-Email-Kind": "coach-bulk" },
        });
        return { ok: true as const };
      } catch (err) {
        return {
          ok: false as const,
          clientId: member.clientId,
          reason:   err instanceof Error ? err.message : "send failed",
        };
      }
    }));
    for (const o of outcomes) {
      if (o.ok) result.sent += 1;
      else result.failed.push({ clientId: o.clientId, reason: o.reason });
    }
  }
  return result;
}
