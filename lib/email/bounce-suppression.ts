/**
 * App-level email suppression list, fed by Resend deliverability webhooks.
 *
 * Repeatedly sending to hard-bounced addresses is how a young sending
 * domain's reputation dies — and since the 2026-07-07 provider split it
 * damages BOTH providers (Cloudflare digests + Resend fallback). Resend and
 * Cloudflare each keep their own provider-side suppression list, but neither
 * stops OUR producers from enqueueing; this KV list closes that loop:
 *
 *   • `/api/webhooks/resend` marks recipients on PERMANENT bounce (90d) or
 *     spam complaint (365d). Transient bounces (full mailbox, greylisting)
 *     never suppress.
 *   • The consumer's `sendQueuedEmail` checks the mark for MARKETING_TYPES
 *     only and skips. Transactional lifecycle mail (payment failed, bank
 *     warnings) still sends — it's required mail and low-volume.
 *
 * Plain TS, KV-only — safe to import from the consumer worker (no Next.js
 * paths). Both workers share the same KV_CACHE namespace, so a mark written
 * by the main-worker webhook is visible to the consumer immediately-ish
 * (KV eventual consistency is fine for a reputation guard). All operations
 * are best-effort and fail OPEN: a KV hiccup must never block mail.
 */

import type { KVNamespace } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "email.bounce-suppression" });

export type SuppressionKind = "bounce" | "complaint";

export interface EmailSuppression {
  kind: SuppressionKind;
  at:   string; // ISO timestamp of the triggering event
}

/** Permanent bounce → 90 days. The mailbox may come back (new owner, fixed
 *  typo domain); KV TTL self-expires the mark. */
const BOUNCE_TTL_SECONDS = 90 * 24 * 60 * 60;
/** Spam complaint → 365 days. "This is spam" is a stronger signal than a
 *  bounce — mailbox providers weigh complaints far more heavily. */
const COMPLAINT_TTL_SECONDS = 365 * 24 * 60 * 60;

export function emailSuppressionKey(email: string): string {
  return `email_bounce:${email.trim().toLowerCase()}`;
}

/** Record a suppression. Idempotent (a Svix retry just re-puts the same
 *  mark). Never throws. */
export async function markEmailSuppressed(
  kv:    KVNamespace,
  email: string,
  kind:  SuppressionKind,
  at?:   string,
): Promise<void> {
  if (!email || !email.includes("@")) return;
  const value: EmailSuppression = { kind, at: at ?? new Date().toISOString() };
  try {
    await kv.put(emailSuppressionKey(email), JSON.stringify(value), {
      expirationTtl: kind === "complaint" ? COMPLAINT_TTL_SECONDS : BOUNCE_TTL_SECONDS,
    });
  } catch (err) {
    log.warn("suppression_write_failed", { err, kind });
  }
}

/** Read the active suppression for an address, or null. Fails OPEN (null)
 *  on any KV/parse error — a reputation guard must never block real mail. */
export async function getEmailSuppression(
  kv:    KVNamespace,
  email: string,
): Promise<EmailSuppression | null> {
  if (!email || !email.includes("@")) return null;
  try {
    const raw = await kv.get(emailSuppressionKey(email));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EmailSuppression;
    return parsed.kind === "bounce" || parsed.kind === "complaint" ? parsed : null;
  } catch {
    return null;
  }
}
