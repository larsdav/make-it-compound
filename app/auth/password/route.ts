/**
 * POST /auth/password — email + password sign-in (2026-06-12).
 *
 * The escape hatch from magic-link-only auth: a user who has SET a password
 * (Settings → Security) can sign in without the email round-trip. Magic link
 * remains the default and the recovery path ("forgot password" = sign in
 * with a link, then reset the password in settings — no separate reset flow
 * to phish).
 *
 * Implemented as a NATIVE form POST (not a Server Action): the success path
 * needs the session cookies + the post-auth redirect chain
 * (`completePostAuth` — same bootstrap as /auth/callback and /auth/confirm,
 * so password sign-ins get identical profile/session/MFA handling), and a
 * plain HTML form keeps this flow alive even when client hydration is
 * broken (the Next 16.2.6 `isAbsoluteUrl` dev issue).
 *
 * Security: same app-layer Turnstile gate + KV rate limits as the
 * magic-link actions; failures all redirect to /login?error=… with stable
 * codes from AUTH_LINK_ERRORS. Wrong-password and unknown-email are the
 * SAME code (`invalid_credentials`) — anti-enumeration.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import { completePostAuth } from "@/lib/auth/post-login";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimitKv } from "@/lib/rate-limit";
import { detectFailedLoginBurst } from "@/lib/anomaly";
import { writeAuditLog } from "@/lib/audit";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";
import { isSupabaseCaptchaError } from "@/lib/turnstile";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.password" });

const formSchema = z.object({
  email:    z.string().email().max(254).transform((s) => s.toLowerCase().trim()),
  password: z.string().min(1).max(256),
});

function loginRedirect(origin: string, error: string, next: string | null): NextResponse {
  const url = new URL("/login", origin);
  url.searchParams.set("error", error);
  url.searchParams.set("mode", "password");
  if (next) url.searchParams.set("next", next);
  // 303 so the browser re-requests /login with GET after our POST.
  return NextResponse.redirect(url, 303);
}

export async function POST(request: NextRequest) {
  const { origin } = new URL(request.url);
  const form = await request.formData();
  const next = safeNextPath(form.get("next")?.toString() ?? null);

  const parsed = formSchema.safeParse({
    email:    form.get("email")?.toString() ?? "",
    password: form.get("password")?.toString() ?? "",
  });
  if (!parsed.success) return loginRedirect(origin, "invalid_credentials", next);
  const { email, password } = parsed.data;

  const ip =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const userAgent = request.headers.get("user-agent");

  const env = await getEnvAsync();
  // Tighter than the magic-link limits — passwords are brute-forceable.
  const ipLimit = await rateLimitKv(env.KV_CACHE, `pwd:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  const emailLimit = await rateLimitKv(env.KV_CACHE, `pwd:email:${email}`, 5, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent });
    return loginRedirect(origin, "password_rate_limited", next);
  }

  // Captcha verified by Supabase native CAPTCHA via options.captchaToken — the
  // Turnstile widget injects the `cf-turnstile-response` hidden field into the
  // form, and we forward it to Supabase rather than redeeming it app-side (the
  // token is single-use; double-redeeming would fail every sign-in). The KV
  // rate limits above remain the app-layer brute-force defense.
  const captchaToken = form.get("cf-turnstile-response")?.toString();

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: { captchaToken },
  });

  if (error || !data.session) {
    void detectFailedLoginBurst({ ip, userAgent });
    const captchaFailed = isSupabaseCaptchaError(error);
    log.warn("password_signin_rejected", {
      emailPrefix: email.slice(0, 3),
      code:   (error as { code?: string } | null)?.code ?? null,
      status: (error as { status?: number } | null)?.status ?? null,
    });
    // SOC2 CC7.2 — record the failed authentication attempt (no full email /
    // password in the audit row; the emailPrefix is enough to correlate a
    // targeted attack without storing PII).
    void writeAuditLog(request, {
      userId:  null,
      action:  "auth.login_failed",
      success: false,
      metadata: { reason: captchaFailed ? "captcha_failed" : "invalid_credentials", method: "password", email_prefix: email.slice(0, 3) },
    });
    // A rejected captcha is not a credential failure — route to the
    // captcha_failed copy so the user re-runs the challenge.
    if (captchaFailed) return loginRedirect(origin, "captcha_failed", next);
    return loginRedirect(origin, "invalid_credentials", next);
  }

  // Session cookies are set; run the shared bootstrap (profile, session
  // mirror, invites, MFA gate) and let it pick the destination.
  return completePostAuth(request, supabase, origin, next ?? "/app");
}
