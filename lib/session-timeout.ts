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
 *   1. Checks the absolute cap against the session-start ANCHOR (below)
 *      when one is available — this runs even when the cookie is missing,
 *      so deleting the cookie cannot extend the ceiling.
 *   2. Checks the cookie. If missing/malformed → mint a fresh one
 *      (anchored at the session start when known); if tampered → redirect
 *      to sign-in.
 *   3. Verifies last_active is within IDLE_TIMEOUT_MS of now. If not
 *      → redirect to sign-in (`?reason=session_timeout`).
 *   4. Verifies the effective issued (anchor when available, else the
 *      cookie's own issued) is within MAX_SESSION_MS of now. If not
 *      → redirect to sign-in.
 *   5. On success, refreshes last_active to now, preserves/re-anchors
 *      issued.
 *
 * Absolute-cap anchor (AUTH-2, 2026-07-01): the cookie alone could not
 * hold the 12h ceiling — a client that deletes (or corrupts) `mic-activity`
 * used to get a fresh cookie with `issued = now`, resetting the absolute
 * clock at will. The middleware therefore passes `sessionStartMs`, derived
 * from the verified Supabase JWT's `amr` claims (earliest auth-method
 * timestamp = when this session actually signed in; it survives token
 * refreshes but NOT a re-authentication, which is exactly the event that
 * legitimately restarts the clock). When the anchor is present it is
 * authoritative for the absolute cap and for the `issued` of any minted/
 * refreshed cookie; the cookie's own signed `issued` remains the fallback
 * for requests where the JWT wasn't locally verifiable.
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
 * while preserving/re-anchoring issued).
 *
 * `sessionStartMs` is the authoritative session-start anchor (ms since
 * epoch) derived from the verified Supabase JWT — see the file header.
 * Pass null/undefined when no locally-verified JWT is available; the check
 * then falls back to the cookie's own signed `issued` for the absolute cap
 * (the pre-anchor behavior).
 */
export async function checkAndRefreshActivity(
  cookieValue:     string | undefined,
  secret:          string | undefined,
  sessionStartMs?: number | null,
): Promise<ActivityCheckResult> {
  // No secret configured → bypass the check entirely (dev/test).
  if (!secret) return { valid: true };

  const now = Date.now();
  const anchor =
    typeof sessionStartMs === "number" && Number.isFinite(sessionStartMs) && sessionStartMs > 0
      ? sessionStartMs
      : null;

  // Absolute cap against the auth-time anchor FIRST — independent of the
  // cookie, so a deleted/corrupted cookie can never extend the ceiling
  // (AUTH-2). A session over the cap redirects to re-auth no matter what
  // state its activity cookie is in.
  if (anchor !== null && now - anchor > MAX_SESSION_MS) {
    return { valid: false, reason: "max_session" };
  }

  if (!cookieValue) {
    // Legitimately absent on the first portal request after sign-in — mint
    // the first cookie. Anchor `issued` at the session's real auth time when
    // known, so clearing the cookie mid-session re-mints it with the
    // ORIGINAL clock, not a fresh one. Without an anchor (JWT not locally
    // verified on this request) fall back to issued=now; the per-request
    // anchor check above catches any over-cap session on its next anchored
    // request, so the fallback can't be ridden past the ceiling.
    return { valid: false, reason: "missing", newCookie: await buildCookie(secret, anchor ?? undefined) };
  }

  const parts = cookieValue.split(".");
  // New format: issued.ts.sig (3 parts). Legacy format (ts.sig) and other
  // corruption are not a security signal — re-mint (anchored when possible,
  // same rationale as the missing branch) so timeout tracking resumes.
  if (parts.length !== 3) {
    return { valid: false, reason: "malformed", newCookie: await buildCookie(secret, anchor ?? undefined) };
  }
  const [issuedPart, tsPart, sigPart] = parts as [string, string, string];

  const issued = parseInt(issuedPart, 10);
  const ts     = parseInt(tsPart, 10);
  if (!Number.isFinite(issued) || !Number.isFinite(ts)) {
    return { valid: false, reason: "malformed", newCookie: await buildCookie(secret, anchor ?? undefined) };
  }

  const expected = await hmac(secret, `${issuedPart}.${tsPart}`);
  if (!timingSafeEqualStr(expected, sigPart)) return { valid: false, reason: "bad_signature" };

  if (now - ts > IDLE_TIMEOUT_MS) {
    return { valid: false, reason: "expired" };
  }
  // Absolute cap: the anchor is authoritative when present — it survives
  // cookie deletion AND correctly restarts the clock on a genuine
  // re-authentication (new session ⇒ new amr timestamps ⇒ new anchor, even
  // if a stale cookie from the previous session is still in the jar). The
  // cookie's signed `issued` is the fallback for un-anchored requests.
  const effectiveIssued = anchor ?? issued;
  if (now - effectiveIssued > MAX_SESSION_MS) {
    return { valid: false, reason: "max_session" };
  }

  // Valid + within both windows → refresh ts, preserve/re-anchor issued.
  return { valid: true, newCookie: await buildCookie(secret, effectiveIssued) };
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
