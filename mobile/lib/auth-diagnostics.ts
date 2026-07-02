import * as Sentry from "@sentry/react-native";

/**
 * Decisive auth-js debug lines that mean a PERSISTED session was just thrown
 * away on this client — i.e. the user is about to land back on the email
 * screen. We deliberately do NOT watch the generic "refresh failed" line: a
 * transient (retryable) network failure logs that but KEEPS the session, so it
 * isn't our bug. Only a non-retryable server rejection ("removing the session")
 * or an invalid/partial stored blob ("... not valid") actually drops it.
 */
const DROP_LINES = [
  "removing the session",
  "session is not valid",
  "session from storage is not valid",
];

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
 * The hook stays as a tripwire for the remaining rarer causes (OS kill
 * mid-refresh losing the rotated token, corrupt storage blob).
 *
 * Safety: matches only the allowlisted drop lines and extracts scalar error
 * fields — it never logs a raw debug arg, so the session/token blobs auth-js
 * passes on other debug lines are never captured. Sentry is disabled outside
 * production builds, so on a dev/preview build the __DEV__ console.warn is the
 * visible signal (adb logcat / Metro).
 */
export function authDebug(...args: unknown[]): void {
  const text = args.map((a) => (typeof a === "string" ? a : "")).join(" ");
  if (!DROP_LINES.some((line) => text.includes(line))) return;

  const { reason, code, status } = safeReason(args);

  if (__DEV__) {
    console.warn(
      `[auth] persisted session dropped on cold start — code=${code ?? "?"} status=${status ?? "?"} reason="${reason}"`,
    );
  }
  Sentry.captureMessage("auth_session_dropped", {
    level: "warning",
    tags: { auth_drop_code: code ?? "unknown", auth_drop_status: String(status ?? "") },
  });
}
