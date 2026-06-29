/**
 * Step-up MFA — proves the user passed an MFA challenge in the last N
 * minutes, on top of the session-long AAL2 that Supabase grants.
 *
 * Why:
 *   Supabase's AAL2 is binary and persists for the lifetime of the
 *   session. For destructive / high-impact actions we want a tighter
 *   "verified recently" gate so a session that wandered off with a
 *   logged-in laptop can't be used to destroy the account or exfiltrate
 *   data. Currently gated: account deletion, MFA factor removal,
 *   recovery-code regeneration, session revocation, and data export.
 *   (The app is read-only Plaid aggregation — there is no money-movement
 *   action to gate.)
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

import { cookies, headers } from "next/headers";
import { timingSafeEqualStr } from "@/lib/crypto";
import { logger } from "@/lib/log";

const log = logger.child({ module: "mfa.step-up" });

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


/**
 * Stamp the step-up cookie. Call after a successful TOTP verify (or
 * recovery-code consumption) so subsequent sensitive actions can
 * recognise "user just completed MFA".
 *
 * The cookie is bound to `userId` (signed `${ts}:${userId}`), exactly like the
 * bearer token, so a step-up proof minted for one account can't authorise a
 * DIFFERENT signed-in user's sensitive action on a shared browser.
 */
export async function stampStepUp(userId: string): Promise<void> {
  const secret = getSecret();
  if (!secret) return; // dev/test bypass — `requireRecentMfa` likewise no-ops

  const ts = String(Date.now());
  const sig = await hmac(secret, `${ts}:${userId}`);
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, `${ts}.${sig}`, {
    httpOnly: true,
    secure:   true,
    sameSite: "lax",
    path:     "/",
    maxAge:   COOKIE_MAX_AGE,
  });
}

/**
 * Bearer-client step-up: mint a header token bound to the user. Issued by
 * POST /api/auth/step-up after it verifies a fresh `totp` entry in the
 * access token's `amr` claims; the mobile client replays it as
 * `x-mic-step-up` on gated calls. User binding (unlike the cookie) because
 * a header travels with explicit code, not a browser jar.
 */
export const STEP_UP_HEADER = "x-mic-step-up";

export async function mintStepUpToken(userId: string): Promise<string | null> {
  const secret = getSecret();
  if (!secret) return null;
  const ts = String(Date.now());
  const sig = await hmac(secret, `${ts}:${userId}`);
  return `${ts}.${sig}`;
}

/** Verify an `x-mic-step-up` header token for `userId` within `maxAgeMs`.
 *  Returns true when valid; false on any miss (caller falls back to the
 *  cookie check / redirect flow). */
async function checkStepUpHeader(userId: string, maxAgeMs: number): Promise<boolean> {
  const secret = getSecret();
  if (!secret) return false; // cookie path already no-ops without a secret
  let raw: string | null = null;
  try {
    raw = (await headers()).get(STEP_UP_HEADER);
  } catch {
    return false; // outside a request context
  }
  if (!raw) return false;
  const dot = raw.lastIndexOf(".");
  if (dot < 1) return false;
  const tsPart = raw.slice(0, dot);
  const sigPart = raw.slice(dot + 1);
  const ts = parseInt(tsPart, 10);
  if (!Number.isFinite(ts)) return false;
  const expected = await hmac(secret, `${tsPart}:${userId}`);
  if (!timingSafeEqualStr(expected, sigPart)) {
    log.warn("step_up_header_denied", { reason: "bad_signature", userId });
    return false;
  }
  if (Date.now() - ts > maxAgeMs) return false;
  log.info("step_up_header_passed", { userId });
  return true;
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
  args: { returnTo: string; maxAgeMs?: number; userId?: string },
): Promise<RequireRecentMfaResult> {
  const secret = getSecret();
  if (!secret) {
    log.warn("step_up_bypassed", { reason: "secret_not_configured", returnTo: args.returnTo });
    return { ok: true };
  }

  const maxAge = args.maxAgeMs ?? DEFAULT_MAX_AGE_MS;

  // Bearer clients can't carry the HttpOnly cookie — accept the header
  // token (user-bound, minted by POST /api/auth/step-up) as an equal proof.
  if (args.userId && (await checkStepUpHeader(args.userId, maxAge))) {
    return { ok: true };
  }
  const cookieStore = await cookies();
  const raw = cookieStore.get(COOKIE_NAME)?.value;

  const stepUpUrl =
    `/auth/mfa?reason=stepup&next=${encodeURIComponent(args.returnTo)}`;

  if (!raw) {
    log.info("step_up_required", { reason: "missing", returnTo: args.returnTo });
    return { ok: false, reason: "missing", redirectTo: stepUpUrl };
  }

  // The cookie is signed `${ts}:${userId}` — without the userId we cannot
  // verify the binding, so fail CLOSED rather than fall back to an unbound
  // check that would accept any user's step-up proof on a shared browser.
  if (!args.userId) {
    log.warn("step_up_denied", { reason: "no_user_id", returnTo: args.returnTo });
    return { ok: false, reason: "missing", redirectTo: stepUpUrl };
  }

  const dot = raw.lastIndexOf(".");
  if (dot < 1) {
    log.warn("step_up_denied", { reason: "malformed", returnTo: args.returnTo });
    return { ok: false, reason: "malformed", redirectTo: stepUpUrl };
  }
  const tsPart = raw.slice(0, dot);
  const sigPart = raw.slice(dot + 1);
  const ts = parseInt(tsPart, 10);
  if (!Number.isFinite(ts)) {
    log.warn("step_up_denied", { reason: "malformed_ts", returnTo: args.returnTo });
    return { ok: false, reason: "malformed", redirectTo: stepUpUrl };
  }

  const expected = await hmac(secret, `${tsPart}:${args.userId}`);
  if (!timingSafeEqualStr(expected, sigPart)) {
    log.warn("step_up_denied", { reason: "bad_signature", returnTo: args.returnTo });
    return { ok: false, reason: "bad_signature", redirectTo: stepUpUrl };
  }

  if (Date.now() - ts > maxAge) {
    log.info("step_up_required", { reason: "expired", returnTo: args.returnTo });
    return { ok: false, reason: "expired", redirectTo: stepUpUrl };
  }

  log.info("step_up_passed", { returnTo: args.returnTo });
  return { ok: true };
}

export { COOKIE_NAME as STEP_UP_COOKIE_NAME };
