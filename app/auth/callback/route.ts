import { NextResponse, type NextRequest } from "next/server";

/**
 * Map a Supabase exchange-failure reason to a stable user-facing error
 * code. The page at /login renders a tailored message per code.
 */
function classifyExchangeFailure(message: string, sbCookies: string[]): string {
  const hasVerifier = sbCookies.some((n) => n.includes("code-verifier"));
  if (!hasVerifier) return "link_cross_browser";
  const m = message.toLowerCase();
  if (m.includes("expired"))      return "link_expired";
  if (m.includes("already") || m.includes("used")) return "link_already_used";
  if (m.includes("flow")  || m.includes("pkce"))   return "link_state_lost";
  return "link_invalid";
}
import { createClient } from "@/lib/auth/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import { completePostAuth } from "@/lib/auth/post-login";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.callback" });

/**
 * Supabase OTP / magic-link callback — PKCE code-exchange path.
 *
 * NOTE: PKCE binds the link to the verifier cookie of the browser that
 * requested it, so it is fragile across stale/second links, incognito, and
 * cross-browser clicks (the `link_state_lost` family below). New magic-link
 * emails route through /auth/confirm (token-hash, cookie-free) instead; this
 * route stays for OAuth and any in-flight PKCE links already in inboxes.
 *
 * After exchanging the code we check MFA status:
 *   - No factors enrolled  → enroll flow (/auth/mfa/enroll)
 *   - Factor enrolled, AAL1 → verify flow (/auth/mfa)
 *   - Already AAL2          → proceed to `next`
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = safeNextPath(searchParams.get("next"));

  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=missing_code`);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    // Surface the underlying Supabase reason in Workers tail so recurring
    // "link_invalid" reports can be triaged. The user-facing message stays
    // generic to avoid leaking auth internals — but we include a short
    // correlation id so a user reporting "it doesn't work" can quote the
    // id and support can grep tail logs for the matching entry.
    //
    // Read cookies off the NextRequest directly rather than next/headers
    // `cookies()` — request.cookies works in both the live edge runtime
    // and Jest unit tests without needing a request-store shim.
    const sbCookieEntries = request.cookies
      .getAll()
      .filter((c) => c.name.startsWith("sb-"));
    const sbCookies = sbCookieEntries.map((c) => c.name);
    // Capture value length (NOT value) so we can tell if the verifier cookie
    // is being written empty vs full. A non-zero length here with a
    // pkce_code_verifier_not_found error means the SDK's cookie storage
    // adapter isn't reading our cookies back correctly.
    const verifierEntry = sbCookieEntries.find((c) => c.name.includes("code-verifier"));
    const verifierLen = verifierEntry?.value?.length ?? 0;
    const verifierPrefix = verifierEntry?.value?.slice(0, 8) ?? "";
    const errorId = crypto.randomUUID().slice(0, 8);
    const supabaseErr = error as { status?: number; code?: string; name?: string; message?: string };
    const cause = classifyExchangeFailure(supabaseErr.message ?? "", sbCookies);
    // Expired / already-used links are routine user behavior (clicked a stale
    // link) — log at `warn` (tail only) so they don't raise a Sentry Issue.
    // The PKCE-specific causes (cross_browser / state_lost / invalid) stay at
    // `error`: they carry the verifier diagnostics added for incident triage.
    const logAt = cause === "link_expired" || cause === "link_already_used" ? log.warn : log.error;
    logAt("exchange_code_failed", {
      errorId,
      cause,
      message: supabaseErr.message,
      code:    supabaseErr.code ?? null,
      status:  supabaseErr.status ?? null,
      name:    supabaseErr.name,
      origin,
      // Don't log the code itself — it's a one-time secret. Log a prefix
      // so support can correlate to a Supabase log entry without exposure.
      codePrefix:  code.slice(0, 6),
      sbCookies,
      hasVerifier: sbCookies.some((n) => n.includes("code-verifier")),
      verifierLen,
      // First 8 chars of the verifier — a real verifier is 43 base64url
      // chars; if this looks like JSON ('{"') or empty, the value is
      // mangled by something between write and read.
      verifierPrefix,
      ua:          request.headers.get("user-agent")?.slice(0, 120) ?? null,
    });

    // `cause` (classified above) drives the user-facing page so it can show
    // something actionable instead of the generic "expired or already used"
    // message. The mapping is intentionally narrow — we don't leak provider
    // internals, just give the user one concrete next step.
    const redirectUrl = new URL("/login", origin);
    redirectUrl.searchParams.set("error", cause);
    redirectUrl.searchParams.set("eid", errorId);
    return NextResponse.redirect(redirectUrl);
  }

  return completePostAuth(request, supabase, origin, next);
}
