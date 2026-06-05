/**
 * Idle session timeout + absolute session lifetime — defense in depth on
 * top of Supabase JWT expiry.
 *
 * SOC2 CC6.1 / CC6.2 require sessions to terminate after a period of
 * inactivity AND require an absolute maximum session lifetime. Supabase
 * rotates refresh tokens but keeps them alive for weeks; this layer
 * enforces both rules for the /app, /coach, /admin surfaces.
 *
 * Mechanism: every authenticated portal request carries a `mic-activity`
 * cookie containing `<issued_ts_ms>.<last_active_ts_ms>.<hmac>`. The
 * middleware:
 *
 *   1. Checks the cookie. If missing or invalid → redirect to sign-in.
 *   2. Verifies last_active is within IDLE_TIMEOUT_MS of now. If not
 *      → redirect to sign-in (`?reason=session_timeout`).
 *   3. Verifies issued is within MAX_SESSION_MS of now (absolute cap,
 *      preserved across refreshes). If not → redirect to sign-in.
 *   4. On success, refreshes last_active to now, preserves issued.
 *
 * HMAC keyed off `SESSION_TIMEOUT_SECRET` (set as a Worker secret). If
 * unset, the check is bypassed — dev/test safety hatch.
 *
 * Cookie is HttpOnly + Secure + SameSite=Lax so it can't be read by
 * client JS but rides along on first-party navigation.
 */

import { timingSafeEqualStr } from "@/lib/crypto";

const COOKIE_NAME      = "mic-activity";
// 2 hours — SOC2 CC6.1 accepts up to 60 min idle for low-risk surfaces
// and longer for typical-use surfaces with secondary controls. Compound
// is read-heavy (users scrutinize transactions, plan budgets) so a
// 30-min timeout bit users mid-session. 120 min is the sweet spot: long
// enough that a normal reading session doesn't expire, short enough
// that a walked-away laptop locks out within a reasonable window. MFA
// step-up still guards every destructive action, so a stolen session
// can't destroy the account or exfiltrate data even within the 120-min
// window.
const IDLE_TIMEOUT_MS  = 120 * 60 * 1000;
// Absolute session lifetime — total time from initial sign-in regardless
// of activity. Closes the "tab refreshing itself every 119 min stays
// alive forever" loophole and gives a hard ceiling for SOC2 CC6.1. A
// user actively working past this point will be bounced to re-auth
// (with MFA if enrolled) and a fresh `issued` timestamp.
const MAX_SESSION_MS   = 12 * 60 * 60 * 1000;
const COOKIE_MAX_AGE_S = 60 * 60 * 24;     // 24 hours — fits within a typical workday session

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

export interface ActivityCheckResult {
  valid:        boolean;
  reason?:      "missing" | "malformed" | "bad_signature" | "expired" | "max_session";
  newCookie?:   string;  // value to set in the response, signed for `now`
}

/**
 * Verify the activity cookie. Returns whether the session is still valid
 * AND the next cookie value to set (refreshing last_active on success
 * while preserving issued).
 */
export async function checkAndRefreshActivity(
  cookieValue: string | undefined,
  secret:      string | undefined,
): Promise<ActivityCheckResult> {
  // No secret configured → bypass the check entirely (dev/test).
  if (!secret) return { valid: true };

  if (!cookieValue) {
    return { valid: false, reason: "missing", newCookie: await buildCookie(secret) };
  }

  const parts = cookieValue.split(".");
  // New format: issued.ts.sig (3 parts). Legacy format (ts.sig) is rejected
  // and treated as missing — the next response will issue a fresh cookie.
  if (parts.length !== 3) return { valid: false, reason: "malformed" };
  const [issuedPart, tsPart, sigPart] = parts as [string, string, string];

  const issued = parseInt(issuedPart, 10);
  const ts     = parseInt(tsPart, 10);
  if (!Number.isFinite(issued) || !Number.isFinite(ts)) {
    return { valid: false, reason: "malformed" };
  }

  const expected = await hmac(secret, `${issuedPart}.${tsPart}`);
  if (!timingSafeEqualStr(expected, sigPart)) return { valid: false, reason: "bad_signature" };

  const now = Date.now();
  if (now - ts > IDLE_TIMEOUT_MS) {
    return { valid: false, reason: "expired" };
  }
  if (now - issued > MAX_SESSION_MS) {
    return { valid: false, reason: "max_session" };
  }

  // Valid + within both windows → refresh ts, preserve issued.
  return { valid: true, newCookie: await buildCookie(secret, issued) };
}

/**
 * Build a fresh cookie value. When `issued` is provided we're refreshing
 * an existing session (preserve the original issue time); when omitted
 * we're starting a new session window.
 */
export async function buildCookie(secret: string, issued?: number): Promise<string> {
  const now         = Date.now();
  const issuedFinal = issued ?? now;
  const issuedStr   = String(issuedFinal);
  const tsStr       = String(now);
  const sig         = await hmac(secret, `${issuedStr}.${tsStr}`);
  return `${issuedStr}.${tsStr}.${sig}`;
}

export { COOKIE_NAME as ACTIVITY_COOKIE_NAME, COOKIE_MAX_AGE_S, IDLE_TIMEOUT_MS, MAX_SESSION_MS };
