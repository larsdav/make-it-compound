import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/auth/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import { completePostAuth } from "@/lib/auth/post-login";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.confirm" });

/**
 * Token-hash magic-link confirmation — the cookie-free counterpart to
 * /auth/callback.
 *
 * Why this exists: the PKCE code-exchange path (/auth/callback) binds a link
 * to the `code-verifier` cookie of the exact browser that requested it. That
 * makes magic links fragile — opening an older/stale link, an incognito tab,
 * a different browser, or letting a mail scanner touch the flow all produce
 * `link_state_lost` / `link_cross_browser` failures because the verifier no
 * longer matches the code.
 *
 * `verifyOtp({ type, token_hash })` validates the link server-side against
 * Supabase WITHOUT a verifier cookie, so none of those failure modes apply.
 * The Supabase email-template button MUST build the URL from `.SiteURL` and
 * hardcode the type — NOT `{{ .RedirectTo }}` / `{{ .Type }}`:
 *
 *   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=magiclink&next=/app
 *
 * Two gotchas this avoids (both caused a prod outage — see git history):
 *   - `{{ .Type }}` is NOT an available template variable; it renders empty,
 *     and an empty `type` fails the VALID_TYPES check below → missing_code.
 *   - `{{ .RedirectTo }}&token_hash=…` only yields a valid URL when RedirectTo
 *     already contains a `?`. When Supabase falls back to the Site URL (e.g.
 *     the requested redirect isn't allowlisted), it doesn't — producing
 *     `…/auth/callback&token_hash=…`, a single 404'ing path segment. Keep the
 *     Site URL path-free (`https://makeitcompound.com`) and allowlist
 *     `/auth/confirm`. Each email template hardcodes its own type/next
 *     (magiclink→/app, signup→/app/onboarding, invite→/app/onboarding,
 *     recovery→/app, email_change→/app/settings).
 *
 * On success the SDK writes the session cookies via the same `setAll` adapter
 * used everywhere else, then we hand off to the shared post-auth bootstrap.
 */

// Allowlist of OTP types we accept on this route. `type` arrives from the
// email template URL; validate it rather than trusting it blindly.
const VALID_TYPES: ReadonlySet<string> = new Set<EmailOtpType>([
  "magiclink",
  "signup",
  "invite",
  "recovery",
  "email_change",
  "email",
]);

/**
 * Map a verifyOtp failure to the same stable error codes /login renders.
 * No verifier cookie is involved here, so the cross-browser / state-lost
 * codes don't apply — token-hash failures are only expired / used / invalid.
 */
function classifyConfirmFailure(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("expired")) return "link_expired";
  if (m.includes("already") || m.includes("used")) return "link_already_used";
  return "link_invalid";
}

/**
 * Causes that are routine, user/client-side conditions — NOT server faults.
 * A user clicking a stale or already-consumed link is expected behavior, so
 * these log at `warn` (kept in Workers tail for triage) instead of `error`
 * (which forwards to Sentry as an Issue). Mirrors the "401s are routine
 * expiry, never reported" convention. Anything else (`link_invalid` /
 * unrecognized) still raises a Sentry Issue so genuine breakage is visible.
 */
const ROUTINE_CONFIRM_CAUSES: ReadonlySet<string> = new Set([
  "link_expired",
  "link_already_used",
]);

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = safeNextPath(searchParams.get("next"));

  if (!tokenHash || !type || !VALID_TYPES.has(type)) {
    return NextResponse.redirect(`${origin}/login?error=missing_code`);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({
    type: type as EmailOtpType,
    token_hash: tokenHash,
  });

  if (error) {
    const errorId = crypto.randomUUID().slice(0, 8);
    const supabaseErr = error as { status?: number; code?: string; name?: string; message?: string };
    const cause = classifyConfirmFailure(supabaseErr.message ?? "");
    // Routine (expired / already-used) → warn (tail only); unexpected → error (Sentry Issue).
    const logAt = ROUTINE_CONFIRM_CAUSES.has(cause) ? log.warn : log.error;
    logAt("verify_otp_failed", {
      errorId,
      cause,
      message: supabaseErr.message,
      code:    supabaseErr.code ?? null,
      status:  supabaseErr.status ?? null,
      name:    supabaseErr.name,
      type,
      origin,
      ua: request.headers.get("user-agent")?.slice(0, 120) ?? null,
    });

    const redirectUrl = new URL("/login", origin);
    redirectUrl.searchParams.set("error", cause);
    redirectUrl.searchParams.set("eid", errorId);
    return NextResponse.redirect(redirectUrl);
  }

  return completePostAuth(request, supabase, origin, next);
}
