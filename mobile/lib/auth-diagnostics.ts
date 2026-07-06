import * as Sentry from "@sentry/react-native";

/**
 * Decisive auth-js debug lines that mean a PERSISTED session was just thrown
 * away on this client — i.e. the user is about to land back on the email
 * screen. We deliberately do NOT watch the generic "refresh failed" line: a
 * transient (retryable) network failure logs that but KEEPS the session, so it
 * isn't our bug.
 *
 * Two families, handled differently:
 *  - REMOVAL_LINES — a non-retryable server rejection removed the session.
 *    Always a real drop; the line carries the AuthError (code/status).
 *  - INVALID_LINES — the stored blob failed `_isValidSession`. CAUTION:
 *    `_recoverAndRefresh` logs `'session is not valid'` even when storage held
 *    NOTHING (`currentSession === null` — a plainly signed-out user); only the
 *    `_removeSession()` call is guarded by the null check, not the debug line.
 *    Reporting that line unconditionally fired a false `auth_session_dropped`
 *    on EVERY signed-out cold start — the 7.6k-event, empty-status Sentry
 *    flood that "regressed" the resolved issue (fixed 2026-07-06). So these
 *    lines only report when the immediately-preceding `'session from storage'`
 *    debug line actually carried a blob.
 */
const REMOVAL_LINES = ["removing the session"];
const INVALID_LINES = ["session is not valid", "session from storage is not valid"];

/** Whether the most recent `'session from storage'` debug line carried an
 *  actual stored blob (vs `null` for a signed-out user). auth-js logs that
 *  line synchronously immediately before validating, in BOTH call sites
 *  (`#getSession()` and `#_recoverAndRefresh()`), so this flag is always
 *  fresh when an INVALID_LINES match arrives. Presence check only — the blob
 *  itself is never read or serialized. */
let lastStoredBlobPresent = false;

/** Pull ONLY scalar error fields from the debug args — never serialize an arg
 *  wholesale, because auth-js debug lines also carry the full session blob
 *  (incl. access + refresh tokens). The failure line's last arg is an
 *  AuthError ({ code, status, name, message }); the message ("Invalid Refresh
 *  Token: Already Used", "refresh_token_not_found", …) is the reason, with no
 *  secret in it. */
function safeReason(args: unknown[]): { reason: string; code?: string; status?: number } {
  for (const a of args) {
    if (a && typeof a === "object") {
      const e = a as { code?: unknown; status?: unknown; name?: unknown; message?: unknown };
      if (e.code != null || e.status != null || e.name != null) {
        return {
          reason:
            typeof e.message === "string"
              ? e.message.slice(0, 200)
              : String(e.name ?? "auth_error"),
          code: typeof e.code === "string" ? e.code : undefined,
          status: typeof e.status === "number" ? e.status : undefined,
        };
      }
    }
  }
  return { reason: "session_invalidated" };
}

/**
 * Diagnostic logger wired as the Supabase auth `debug` hook (lib/supabase.ts)
 * to root-cause the "mobile drops back to the email screen after time away"
 * report (2026-06-23). The biometric AppLock only covers a LIVE session, so a
 * dropped session lands on email with no way for Face ID to help — this records
 * WHY the session was dropped (reuse-revocation vs server timeout vs corrupt
 * blob) instead of leaving it silent.
 *
 * RESOLVED 2026-07-01: the dominant cause was found via these events
 * (`refresh_token_not_found`, 400) — the WEB portal's logout route signed out
 * with scope "global", and the IdleWatcher fires it automatically after 120
 * min of tab inactivity, revoking the phone's refresh token whenever a web
 * tab idled out. Fixed to scope "local" (specs/auth-and-sessions.md §Logout).
 *
 * FALSE-POSITIVE FIX 2026-07-06: the hook itself was flooding Sentry — see
 * INVALID_LINES above. It stays as a tripwire for the remaining rarer causes
 * (OS kill mid-refresh losing the rotated token, corrupt storage blob), now
 * gated on a blob actually having been present.
 *
 * Safety: matches only the allowlisted drop lines and extracts scalar error
 * fields — it never logs a raw debug arg, so the session/token blobs auth-js
 * passes on other debug lines are never captured. Sentry is disabled outside
 * production builds, so on a dev/preview build the __DEV__ console.warn is the
 * visible signal (adb logcat / Metro).
 */
export function authDebug(...args: unknown[]): void {
  const text = args.map((a) => (typeof a === "string" ? a : "")).join(" ");

  // Track the load line that precedes every validity check. Its own text must
  // not be confused with the "…is not valid" verdict line, which also contains
  // the words "session from storage".
  if (text.includes("session from storage") && !text.includes("not valid")) {
    lastStoredBlobPresent = args.some((a) => typeof a === "object" && a !== null);
    return;
  }

  const isRemoval = REMOVAL_LINES.some((line) => text.includes(line));
  const isInvalid = INVALID_LINES.some((line) => text.includes(line));
  if (!isRemoval && !isInvalid) return;
  // "not valid" with nothing in storage = a signed-out cold start, not a drop.
  if (!isRemoval && !lastStoredBlobPresent) return;

  const { reason, code, status } = safeReason(args);
  // An invalid stored blob carries no AuthError — give it a distinct, greppable
  // code so it never aggregates with server-rejection drops in Sentry.
  const dropCode = code ?? (isInvalid ? "stored_blob_invalid" : "unknown");

  if (__DEV__) {
    console.warn(
      `[auth] persisted session dropped on cold start — code=${dropCode} status=${status ?? "?"} reason="${reason}"`,
    );
  }
  Sentry.captureMessage("auth_session_dropped", {
    level: "warning",
    tags: { auth_drop_code: dropCode, auth_drop_status: String(status ?? "") },
  });
}
