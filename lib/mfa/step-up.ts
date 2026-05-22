/**
 * Step-up MFA — proves the user passed an MFA challenge in the last N
 * minutes, on top of the session-long AAL2 that Supabase grants.
 *
 * Why:
 *   Supabase's AAL2 is binary and persists for the lifetime of the
 *   session. For sensitive actions (account delete, recovery-code
 *   regen, MFA factor remove, large transfers) we want a tighter
 *   "verified recently" gate so a session that wandered off with a
 *   logged-in laptop can't drain the account.
 *
 * How:
 *   - When the user passes a TOTP challenge at /auth/mfa, the route sets
 *     a `mic-mfa-step` cookie containing `<unix_ms>.<hmac>` signed with
 *     STEP_UP_SECRET (or SESSION_TIMEOUT_SECRET as a fallback).
 *   - Server actions / route handlers that need step-up call
 *     `requireRecentMfa(maxAgeMs)`. On success, returns ok. On miss,
 *     returns a redirect URL the caller should navigate to.
 *
 * This lives next to the MFA verify code in lib/mfa/ rather than
 * lib/auth/ because the trigger is "MFA was just performed" — not a
 * generic auth concept.
 */

import { cookies } from "next/headers";

const COOKIE_NAME    = "mic-mfa-step";
const COOKIE_MAX_AGE = 60 * 60 * 24;          // 24h — gate at use time
const DEFAULT_MAX_AGE_MS = 5 * 60 * 1000;     // 5 min default

function getSecret(): string | null {
  return (
    process.env.STEP_UP_SECRET ??
    process.env.SESSION_TIMEOUT_SECRET ??
    null
  );
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Stamp the step-up cookie. Call after a successful TOTP verify (or
 * recovery-code consumption) so subsequent sensitive actions can
 * recognise "user just completed MFA".
 */
export async function stampStepUp(): Promise<void> {
  const secret = getSecret();
  if (!secret) return; // dev/test bypass — `requireRecentMfa` likewise no-ops

  const ts = String(Date.now());
  const sig = await hmac(secret, ts);
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, `${ts}.${sig}`, {
    httpOnly: true,
    secure:   true,
    sameSite: "lax",
    path:     "/",
    maxAge:   COOKIE_MAX_AGE,
  });
}

export interface RequireRecentMfaResult {
  ok:         boolean;
  reason?:    "missing" | "expired" | "malformed" | "bad_signature";
  // Where the caller should send the user to satisfy step-up. Always set
  // on a non-ok result; nav target is /auth/mfa with the original path
  // as `next` and a `reason=stepup` flag the verify page surfaces.
  redirectTo?: string;
}

/**
 * Check whether MFA was passed within `maxAgeMs`. If not, returns
 * a redirect URL the caller should respond with (server action: throw
 * `redirect(...)`; route handler: NextResponse.redirect()).
 *
 * Returns ok=true (with no redirect) when the secret isn't configured —
 * dev/test environments stay unblocked.
 */
export async function requireRecentMfa(
  args: { returnTo: string; maxAgeMs?: number },
): Promise<RequireRecentMfaResult> {
  const secret = getSecret();
  if (!secret) return { ok: true };

  const maxAge = args.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const cookieStore = await cookies();
  const raw = cookieStore.get(COOKIE_NAME)?.value;

  const stepUpUrl =
    `/auth/mfa?reason=stepup&next=${encodeURIComponent(args.returnTo)}`;

  if (!raw) {
    return { ok: false, reason: "missing", redirectTo: stepUpUrl };
  }

  const dot = raw.lastIndexOf(".");
  if (dot < 1) {
    return { ok: false, reason: "malformed", redirectTo: stepUpUrl };
  }
  const tsPart = raw.slice(0, dot);
  const sigPart = raw.slice(dot + 1);
  const ts = parseInt(tsPart, 10);
  if (!Number.isFinite(ts)) {
    return { ok: false, reason: "malformed", redirectTo: stepUpUrl };
  }

  const expected = await hmac(secret, tsPart);
  if (!constantTimeEqual(expected, sigPart)) {
    return { ok: false, reason: "bad_signature", redirectTo: stepUpUrl };
  }

  if (Date.now() - ts > maxAge) {
    return { ok: false, reason: "expired", redirectTo: stepUpUrl };
  }

  return { ok: true };
}

export { COOKIE_NAME as STEP_UP_COOKIE_NAME };
