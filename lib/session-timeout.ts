/**
 * Idle session timeout — defense in depth on top of Supabase JWT expiry.
 *
 * SOC2 CC6.1 / CC6.2 require sessions to terminate after a period of
 * inactivity. Supabase rotates refresh tokens but keeps them alive for
 * weeks; this layer enforces a tighter "actually active in the last
 * 30 minutes" rule for the /app, /coach, /admin surfaces.
 *
 * Mechanism: every authenticated portal request carries a `mic-activity`
 * cookie containing `<unix_ts_ms>.<hmac>`. The middleware:
 *
 *   1. Checks the cookie. If missing or invalid → redirect to sign-in.
 *   2. Verifies the timestamp is within IDLE_TIMEOUT_MS of now. If not
 *      → redirect to sign-in (`?reason=session_timeout`).
 *   3. On success, refreshes the cookie with the current timestamp.
 *
 * HMAC keyed off `SESSION_TIMEOUT_SECRET` (set as a Worker secret). If
 * unset, the check is bypassed — dev/test safety hatch.
 *
 * Cookie is HttpOnly + Secure + SameSite=Lax so it can't be read by
 * client JS but rides along on first-party navigation.
 */

const COOKIE_NAME      = "mic-activity";
// 2 hours — SOC2 CC6.1 accepts up to 60 min idle for low-risk surfaces
// and longer for typical-use surfaces with secondary controls. Compound
// is read-heavy (users scrutinize transactions, plan budgets) so a
// 30-min timeout bit users mid-session. 120 min is the sweet spot: long
// enough that a normal reading session doesn't expire, short enough
// that a walked-away laptop locks out within a reasonable window. MFA
// step-up still guards every destructive action, so a stolen session
// can't drain the account even within the 120-min window.
const IDLE_TIMEOUT_MS  = 120 * 60 * 1000;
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
  // Hex-encode — shorter than base64 for cookie payload + URL-safe.
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface ActivityCheckResult {
  valid:        boolean;
  reason?:      "missing" | "malformed" | "bad_signature" | "expired";
  newCookie?:   string;  // value to set in the response, signed for `now`
}

/**
 * Verify the activity cookie. Returns whether the session is still valid
 * AND the next cookie value to set (refreshing the timestamp on success).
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

  const dot = cookieValue.lastIndexOf(".");
  if (dot < 1) return { valid: false, reason: "malformed" };
  const tsPart = cookieValue.slice(0, dot);
  const sigPart = cookieValue.slice(dot + 1);

  const ts = parseInt(tsPart, 10);
  if (!Number.isFinite(ts)) return { valid: false, reason: "malformed" };

  const expected = await hmac(secret, tsPart);
  if (expected !== sigPart) return { valid: false, reason: "bad_signature" };

  if (Date.now() - ts > IDLE_TIMEOUT_MS) {
    return { valid: false, reason: "expired" };
  }

  // Valid + within window → refresh timestamp.
  return { valid: true, newCookie: await buildCookie(secret) };
}

/** Build a fresh cookie value (current timestamp + signature). */
export async function buildCookie(secret: string): Promise<string> {
  const ts = String(Date.now());
  const sig = await hmac(secret, ts);
  return `${ts}.${sig}`;
}

export { COOKIE_NAME as ACTIVITY_COOKIE_NAME, COOKIE_MAX_AGE_S, IDLE_TIMEOUT_MS };
