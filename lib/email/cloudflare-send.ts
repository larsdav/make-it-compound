/**
 * Cloudflare Email Sending — thin wrapper over the `send_email` Workers
 * binding (`EMAIL_SEND` in wrangler[.consumer].jsonc).
 *
 * Provider split (2026-07-07): Cloudflare carries the deferrable digest mail
 * (the consumer queue's MARKETING_TYPES) and admin-only alerts; Resend keeps
 * everything transactional (billing, security, bank, coach, lifecycle), the
 * Supabase auth mail, and the marketing audience (Contacts/Topics/broadcasts
 * have no Cloudflare equivalent). Every Cloudflare call site falls back to
 * the existing Resend path on failure, so delivery never regresses while the
 * product is in beta.
 *
 * Cost notes: 3,000 sends/mo included on Workers Paid, then $0.35/1k (vs
 * Resend overage $0.90/1k). Sends to VERIFIED destination addresses (Email
 * Routing destination list — david.larsen@makeitcompound.com) are free and
 * quota-exempt on any plan, which is why the admin-alert senders route here.
 *
 * The binding has NO server-side idempotency (unlike Resend's
 * Idempotency-Key) — retry-sensitive callers (the email queue) keep their
 * own KV dedup marker. Cloudflare sends also never hit the Resend webhook,
 * so they intentionally do NOT bump `email_send_counters` (that counter
 * tracks Resend plan usage for the plan-limit gate).
 */

import { logger } from "@/lib/log";

const log = logger.child({ module: "email.cloudflare" });

/**
 * Narrow structural type for the Email Sending binding's object-payload
 * `send()`. @cloudflare/workers-types still ships only the legacy
 * `SendEmail.send(EmailMessage)` shape, so we declare the beta surface we
 * use ourselves. Replace with the generated type once workers-types
 * catches up.
 */
export interface CloudflareEmailSender {
  send(message: {
    to: string | string[];
    from: { email: string; name?: string };
    subject: string;
    html?: string;
    text?: string;
    replyTo?: string;
    headers?: Record<string, string>;
  }): Promise<{ messageId?: string }>;
}

export interface CloudflareEmailPayload {
  to: string | string[];
  subject: string;
  html: string;
  /** Plain-text alternative. When omitted a crude tag-strip of the HTML is
   *  sent — fine for admin-only mail; user-facing callers should pass the
   *  real htmlToText() output. */
  text?: string;
  /** Defaults to Compound <hello@makeitcompound.com> — the from domain MUST
   *  be onboarded to Email Sending (only makeitcompound.com is). */
  from?: { email: string; name?: string };
  /** Whitelisted headers only (List-Unsubscribe etc.) — a non-whitelisted
   *  header fails the whole send with E_HEADER_NOT_ALLOWED. */
  headers?: Record<string, string>;
}

export const CF_EMAIL_DEFAULT_FROM = { email: "hello@makeitcompound.com", name: "Compound" };

/** Extract the binding's E_* error code, if any (errors carry `.code`). */
export function cfEmailErrorCode(err: unknown): string | null {
  if (err && typeof err === "object" && "code" in err && typeof (err as { code: unknown }).code === "string") {
    return (err as { code: string }).code;
  }
  return null;
}

/**
 * The recipient bounced or reported spam on a PREVIOUS Cloudflare send and
 * is on the suppression list. Treat as permanent for this provider — but the
 * suppression is Cloudflare-local, so callers decide whether the Resend
 * fallback still makes sense (admin alerts: yes; user digests: no — a
 * bounced user address is bad on both providers).
 */
export function isCfRecipientSuppressed(err: unknown): boolean {
  return cfEmailErrorCode(err) === "E_RECIPIENT_SUPPRESSED";
}

/**
 * Send via the Cloudflare binding. Throws on failure (callers fall back to
 * Resend or drop, per their own policy). Never swallows — the caller's
 * bookkeeping (dedup markers, counters) must know whether the send happened.
 */
export async function sendViaCloudflare(
  binding: CloudflareEmailSender,
  payload: CloudflareEmailPayload,
): Promise<void> {
  const result = await binding.send({
    to: payload.to,
    from: payload.from ?? CF_EMAIL_DEFAULT_FROM,
    subject: payload.subject,
    html: payload.html,
    text: payload.text ?? payload.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    headers: payload.headers,
  });
  log.info("cf_email_sent", { messageId: result?.messageId ?? null });
}
