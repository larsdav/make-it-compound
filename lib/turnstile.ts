/**
 * Cloudflare Turnstile server-side verification.
 *
 * IMPORTANT: the Supabase project's NATIVE captcha is intentionally OFF
 * (so the native app, which can't render a widget, can still sign in).
 * That means passing `captchaToken` to `signInWithOtp` does NOTHING —
 * Supabase ignores it. EVERY auth surface that sends a magic link must
 * therefore verify the token in our own server code via this helper.
 * (A stale version of this comment claimed the opposite and left the
 * accept-invite path unprotected — don't reintroduce that assumption.)
 *
 * Use this helper for every form whose POST/Server-Action handler is our
 * own code, including:
 *   - /auth/sign-in + /signup (server actions)
 *   - /auth/accept-invite (server action)
 *   - /coaches/apply (server action)
 *   - /api/coach/connect (route handler)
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
