/**
 * Cloudflare Turnstile server-side verification.
 *
 * Forms that hand the captcha token straight to Supabase (sign-in,
 * signup, accept-invite) do NOT need this helper — Supabase verifies
 * the token natively when `captchaToken` is passed to signInWithOtp.
 *
 * Use this helper for forms whose POST handler is our own code:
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
