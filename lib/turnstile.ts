/**
 * Cloudflare Turnstile server-side verification.
 *
 * IMPORTANT: this helper is ONLY for our OWN routes that are NOT Supabase
 * auth calls. The Supabase project's native CAPTCHA (Cloudflare Turnstile)
 * is ENABLED, so every `supabase.auth.*` flow (sign-in, signup, password,
 * accept-invite) forwards the raw token via `options.captchaToken` and lets
 * Supabase redeem it — a Turnstile token is single-use, so those paths MUST
 * NOT also call this helper (double-redeeming the same token fails). Use this
 * helper only where WE are the verifier because Supabase's CAPTCHA never sees
 * the request:
 *   - /coaches/apply (server action — DB write + email, not a Supabase auth call)
 *   - /api/coach/connect (route handler — auth-gated code lookup)
 *
 * Behavior when TURNSTILE_SECRET_KEY is unset (dev / preview without
 * a configured site key): verification is skipped and the call
 * resolves to `{ ok: true, skipped: true }`. The client side mirrors
 * this by emitting captchaToken="dev" when NEXT_PUBLIC_TURNSTILE_SITE_KEY
 * is empty.
 */

import { isProduction } from "@/lib/prod-guard";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult =
  | { ok: true; skipped?: boolean }
  | { ok: false; error: string; codes?: string[] };

/**
 * User-facing message when Supabase rejects the forwarded captcha token
 * (spent / expired / invalid). The most common cause is a retry that reused a
 * token the first submit already consumed — the widget must re-issue one.
 */
export const CAPTCHA_RETRY_MESSAGE =
  "Couldn't verify you're human. Refresh the page and complete the challenge again.";

/**
 * Detect a Supabase auth error caused by native CAPTCHA verification failing,
 * so callers can surface CAPTCHA_RETRY_MESSAGE instead of a generic error.
 * Supabase returns code "captcha_failed" (status 400); we also match a captcha
 * mention in the message as a defensive fallback across SDK versions.
 */
export function isSupabaseCaptchaError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  return error.code === "captcha_failed" || /captcha/i.test(error.message ?? "");
}

export async function verifyTurnstileToken(
  token: string | null | undefined,
  secret: string | null | undefined,
  remoteIp?: string | null,
): Promise<TurnstileResult> {
  // Always skip in local dev — NODE_ENV=development means next dev or jest.
  if (process.env.NODE_ENV === "development") {
    return { ok: true, skipped: true };
  }

  if (!secret) {
    // Fail closed in production: a missing secret must NOT silently disable
    // the CAPTCHA on abuse-sensitive endpoints (coach apply, coach connect).
    // Dev/preview without a configured site key keep the skip.
    if (isProduction()) {
      return { ok: false, error: "Verification is temporarily unavailable. Please try again later." };
    }
    return { ok: true, skipped: true };
  }
  if (!token || token === "dev") {
    return { ok: false, error: "Captcha required. Please complete the challenge." };
  }

  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token);
  if (remoteIp) body.append("remoteip", remoteIp);

  try {
    const res = await fetch(SITEVERIFY_URL, { method: "POST", body });
    if (!res.ok) {
      return { ok: false, error: "Captcha verification failed. Please try again." };
    }
    const data = (await res.json()) as { success: boolean; "error-codes"?: string[] };
    if (!data.success) {
      return {
        ok: false,
        error: "Captcha verification failed. Please refresh and try again.",
        codes: data["error-codes"],
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Captcha verification failed. Please try again." };
  }
}
