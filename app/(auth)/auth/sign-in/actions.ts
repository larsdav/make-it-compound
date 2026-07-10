"use server";

import { z } from "zod";
import { cookies, headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimitKv } from "@/lib/rate-limit";
import { detectFailedLoginBurst } from "@/lib/anomaly";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";
import { requestMagicLinkSchema } from "@/schemas/api";
import { accountPasswordSchema } from "@/lib/auth/password-schema";
import { isPasswordPwned, BREACHED_PASSWORD_MESSAGE } from "@/lib/auth/pwned-password";
import { isSupabaseCaptchaError, CAPTCHA_RETRY_MESSAGE } from "@/lib/turnstile";
import { track } from "@/lib/analytics/track";
import { subscribeToNewsletter } from "@/lib/marketing/audience";
import { signupsEnabled, SIGNUPS_CLOSED_MESSAGE } from "@/lib/signups";
import { HDYHAU_COOKIE, HDYHAU_COOKIE_MAX_AGE_S, isHdyhauValue } from "@/lib/attribution";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.sign-in.actions" });

/**
 * Stash the optional "how did you hear about us" answer in an HttpOnly cookie
 * (the invite-token cookie pattern) so it survives the email-confirmation
 * round-trip; completePostAuth consumes it at first profile creation.
 * Allowlisted values only; best-effort — never blocks the signup.
 */
async function stashHdyhau(hdyhau: string | undefined): Promise<void> {
  if (!hdyhau || !isHdyhauValue(hdyhau)) return;
  try {
    (await cookies()).set(HDYHAU_COOKIE, hdyhau, {
      httpOnly: true,
      secure:   true,
      sameSite: "lax",
      path:     "/",
      maxAge:   HDYHAU_COOKIE_MAX_AGE_S,
    });
  } catch {
    // best-effort — never block signup
  }
}

/**
 * Self-serve signup: send a magic link to a new email. Unlike requestMagicLink
 * below, this allows Supabase to create a brand-new auth user via
 * shouldCreateUser=true. The trial-bootstrap fires in /auth/callback after
 * first sign-in.
 *
 * Same rate limits as sign-in. Returns silently on rate-limit to avoid
 * leaking which emails were attempted.
 */
export async function requestSignupMagicLink(input: { email: string; redirectTo: string; captchaToken?: string; newsletter?: boolean; hdyhau?: string }) {
  // Pre-launch: self-serve account creation is closed in production.
  if (!signupsEnabled()) return { error: SIGNUPS_CLOSED_MESSAGE };

  const parsed = requestMagicLinkSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request." };

  const { email, redirectTo, captchaToken } = parsed.data;

  const headerStore = await headers();
  const ip =
    headerStore.get("cf-connecting-ip") ??
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const env = await getEnvAsync();
  const ipLimit = await rateLimitKv(env.KV_CACHE, `signup:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: headerStore.get("user-agent") });
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  const emailLimit = await rateLimitKv(env.KV_CACHE, `signup:email:${email.toLowerCase()}`, 5, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!emailLimit.allowed) {
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  // Captcha is verified by SUPABASE's native CAPTCHA protection (Cloudflare
  // Turnstile), not app-side: we forward the raw token via options.captchaToken
  // and Supabase redeems it at siteverify. A Turnstile token is single-use, so
  // we must NOT also redeem it ourselves (verifyTurnstileToken) — that would
  // consume it before Supabase and every auth call would fail. The KV rate
  // limits above remain the app-layer defense. (Custom non-Supabase routes —
  // /coaches/apply, /api/coach/connect — keep verifyTurnstileToken, since
  // Supabase's CAPTCHA only covers Supabase auth endpoints.)
  const supabase = await createClient();
  log.info("signup_otp_calling", {
    emailPrefix:   email.slice(0, 3),
    hasCaptcha:    Boolean(captchaToken),
    redirectHost:  (() => { try { return new URL(redirectTo).host; } catch { return "invalid"; } })(),
  });
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: redirectTo,
      shouldCreateUser: true,
      captchaToken,
    },
  });

  if (error) {
    const status = (error as { status?: number }).status ?? null;
    const code   = (error as { code?: string }).code ?? null;
    const isRateLimit =
      status === 429 ||
      code === "over_email_send_rate_limit" ||
      code === "over_request_rate_limit" ||
      /for security purposes/i.test(error.message ?? "");

    // Rate limits are routine (a retry, or a burst of legitimate signups) —
    // log.warn keeps them out of Sentry Issues. Anything unclassified stays
    // log.error. Mirrors the `logAt` pattern in app/auth/callback/route.ts.
    const logAt = isRateLimit ? log.warn : log.error;
    logAt("signup_otp_rejected", {
      message: error.message,
      status,
      code,
      isRateLimit,
    });

    if (isRateLimit) {
      const secMatch = error.message?.match(/(\d+)\s*seconds?/i);
      const minMatch = error.message?.match(/(\d+)\s*minutes?/i);
      const retryAfterSec =
        secMatch ? parseInt(secMatch[1]!, 10)
        : minMatch ? parseInt(minMatch[1]!, 10) * 60
        : null;
      return {
        error: error.message ?? "Too many requests. Please try again in a moment.",
        code:  "rate_limited",
        retryAfterSec: retryAfterSec ?? undefined,
      };
    }
    if (isSupabaseCaptchaError(error)) return { error: CAPTCHA_RETRY_MESSAGE, code: "captcha_failed" };
    return { error: "Something went wrong. Please try again." };
  }
  log.info("signup_otp_accepted");
  // Anonymous by design — we don't know the userId yet and the email is PII.
  track(env, "magic_link_sent", { metadata: { surface: "signup" } });
  await stashHdyhau(input.hdyhau);
  // Opt-in marketing subscribe (unchecked-by-default box on the signup form).
  // Best-effort + awaited so it actually runs in the request context — the
  // helper swallows its own errors and no-ops in dev/unconfigured.
  if (input.newsletter) {
    try { await subscribeToNewsletter({ email, audience: "consumer", source: "signup" }); }
    catch { /* best-effort — never block signup */ }
  }
  return {};
}

/**
 * Self-serve signup with a password (2026-06-12) — the second door on
 * /signup, mirroring the link/password toggle on /login. Creates the auth
 * user via supabase.auth.signUp; Supabase still sends a CONFIRMATION email
 * (clicking it lands in /auth/confirm like the magic-link path), so the
 * "check your inbox" UX is identical — the user just also has a password
 * for every sign-in after that.
 *
 * Password policy is the shared accountPasswordSchema (>10 chars + all four
 * character classes — see lib/auth/password-policy.ts). `has_password` is
 * stamped into user_metadata so a later change in Settings → Security
 * requires the current password. Same rate limits + app-layer Turnstile as
 * the magic-link signup. Anti-enumeration: signUp on an already-registered
 * email returns an obfuscated success from Supabase — we surface the same
 * "check your inbox" state either way.
 */
export async function signupWithPassword(input: {
  email: string;
  password: string;
  redirectTo: string;
  captchaToken?: string;
  newsletter?: boolean;
  hdyhau?: string;
}) {
  // Pre-launch: self-serve account creation is closed in production.
  if (!signupsEnabled()) return { error: SIGNUPS_CLOSED_MESSAGE };

  const parsed = requestMagicLinkSchema.safeParse({
    email: input.email,
    redirectTo: input.redirectTo,
    captchaToken: input.captchaToken,
  });
  if (!parsed.success) return { error: "Invalid request." };
  const parsedPassword = accountPasswordSchema.safeParse(input.password);
  if (!parsedPassword.success) {
    return { error: parsedPassword.error.issues[0]?.message ?? "Invalid password." };
  }

  const { email, redirectTo, captchaToken } = parsed.data;

  const headerStore = await headers();
  const ip =
    headerStore.get("cf-connecting-ip") ??
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  // Same buckets as the magic-link signup — one combined budget for both doors.
  const env = await getEnvAsync();
  const ipLimit = await rateLimitKv(env.KV_CACHE, `signup:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: headerStore.get("user-agent") });
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }
  const emailLimit = await rateLimitKv(env.KV_CACHE, `signup:email:${email.toLowerCase()}`, 5, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!emailLimit.allowed) {
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  // Reject known-breached passwords (HIBP k-anonymity, fail-open). After the
  // rate-limit gates so spam can't make us hammer the range API.
  if (await isPasswordPwned(parsedPassword.data)) {
    return { error: BREACHED_PASSWORD_MESSAGE };
  }

  // Captcha verified by Supabase native CAPTCHA via options.captchaToken — see
  // requestSignupMagicLink for why we no longer redeem the token app-side.
  const supabase = await createClient();
  log.info("signup_password_calling", { emailPrefix: email.slice(0, 3) });
  const { error } = await supabase.auth.signUp({
    email,
    password: parsedPassword.data,
    options: {
      emailRedirectTo: redirectTo,
      data: { has_password: true },
      captchaToken,
    },
  });

  if (error) {
    const status = (error as { status?: number }).status ?? null;
    const code   = (error as { code?: string }).code ?? null;
    const isRateLimit =
      status === 429 ||
      code === "over_email_send_rate_limit" ||
      code === "over_request_rate_limit" ||
      /for security purposes/i.test(error.message ?? "");
    // "Already registered" is Supabase's obfuscated-success case (masked to
    // an empty success response below, anti-enumeration) — routine, not a bug.
    const isDuplicateEmail = /already (registered|exists)/i.test(error.message ?? "");

    // Rate limits + duplicate-email are routine signup rejections — log.warn
    // keeps them out of Sentry Issues. Anything unclassified stays log.error.
    // Mirrors the `logAt` pattern in app/auth/callback/route.ts.
    const logAt = (isRateLimit || isDuplicateEmail) ? log.warn : log.error;
    logAt("signup_password_rejected", { message: error.message, status, code, isRateLimit, isDuplicateEmail });

    if (isRateLimit) {
      const secMatch = error.message?.match(/(\d+)\s*seconds?/i);
      const minMatch = error.message?.match(/(\d+)\s*minutes?/i);
      const retryAfterSec =
        secMatch ? parseInt(secMatch[1]!, 10)
        : minMatch ? parseInt(minMatch[1]!, 10) * 60
        : null;
      return {
        error: error.message ?? "Too many requests. Please try again in a moment.",
        code:  "rate_limited",
        retryAfterSec: retryAfterSec ?? undefined,
      };
    }
    if (isSupabaseCaptchaError(error)) return { error: CAPTCHA_RETRY_MESSAGE, code: "captcha_failed" };
    // Mask "already registered" along with everything else — anti-enumeration.
    if (isDuplicateEmail) return {};
    return { error: "Something went wrong. Please try again." };
  }

  log.info("signup_password_accepted");
  track(env, "magic_link_sent", { metadata: { surface: "signup_password" } });
  await stashHdyhau(input.hdyhau);
  // Opt-in marketing subscribe (unchecked-by-default box on the signup form).
  if (input.newsletter) {
    try { await subscribeToNewsletter({ email, audience: "consumer", source: "signup" }); }
    catch { /* best-effort — never block signup */ }
  }
  return {};
}

export async function requestMagicLink(input: { email: string; redirectTo: string; captchaToken?: string }) {
  const parsed = requestMagicLinkSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request." };

  const { email, redirectTo, captchaToken } = parsed.data;

  // Rate limit by IP — max 10 attempts per IP per 15 min
  const headerStore = await headers();
  const ip =
    headerStore.get("cf-connecting-ip") ??
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const env = await getEnvAsync();
  const ipLimit = await rateLimitKv(env.KV_CACHE, `signin:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: (await headers()).get("user-agent") });
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  // Rate limit by email — max 5 magic links per email per 15 min
  const emailLimit = await rateLimitKv(env.KV_CACHE, `signin:email:${email.toLowerCase()}`, 5, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!emailLimit.allowed) {
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  // Captcha verified by Supabase native CAPTCHA via options.captchaToken (see
  // requestSignupMagicLink) — not redeemed app-side, the token is single-use.

  // Sign-in flow does NOT pre-check whether the user exists. The earlier
  // implementation called `admin.auth.admin.listUsers({ perPage: 1000 })`
  // and silently returned success when the email wasn't in the result, as
  // an anti-enumeration measure. That broke spectacularly when listUsers
  // returned an empty array (service-role permission glitch, Supabase
  // admin API issue, network blip) — every sign-in silently dropped.
  //
  // Instead, just call signInWithOtp and let Supabase handle the
  // missing-user case. The SDK errors when shouldCreateUser=false and
  // the email isn't registered; we mask that error to the same generic
  // response we use for every other error. Timing-wise this is also
  // safer because we're not doing a full-user-list scan whose latency
  // scales with the user count.
  //
  // We still consult D1 for outstanding invites (different surface).
  const invite = await env.DB_CORE
    .prepare(
      "SELECT id FROM invites " +
      "WHERE email = ? AND redeemed_at IS NULL AND expires_at > ? LIMIT 1",
    )
    .bind(email.toLowerCase(), new Date().toISOString())
    .first<{ id: string }>();

  const supabase = await createClient();
  log.info("signin_otp_calling", {
    emailPrefix: email.slice(0, 3),
    hasInvite:   Boolean(invite),
  });
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: redirectTo,
      // Allow Supabase to create the user record when there's a valid
      // invite waiting — keeps the existing invite-redemption flow
      // unchanged. Otherwise hold to the existing-user constraint.
      shouldCreateUser: Boolean(invite),
      captchaToken,
    },
  });

  // Most Supabase errors get masked behind a generic message so we
  // don't leak provider internals. Two exceptions:
  //   1. "user not found" → preserve anti-enumeration by returning the
  //      same success-shaped response as a real send.
  //   2. Rate-limit errors → surface verbatim because they carry the
  //      EXACT wait time, which is actionable info the user needs.
  if (error) {
    const msg = (error.message ?? "").toLowerCase();
    const code = (error as { code?: string }).code ?? null;
    const status = (error as { status?: number }).status ?? null;

    const looksLikeMissingUser =
      msg.includes("not found") ||
      msg.includes("invalid login") ||
      msg.includes("user not registered") ||
      msg.includes("signups not allowed") ||
      code === "otp_disabled";

    const isRateLimit =
      status === 429 ||
      code === "over_email_send_rate_limit" ||
      code === "over_request_rate_limit" ||
      /for security purposes/i.test(error.message ?? "");

    // Missing-user (anti-enumeration) + rate limits are routine — log.warn
    // keeps them out of Sentry Issues, consistent with the other two
    // rejection sites in this file. Anything unclassified now escalates to
    // log.error (this call used to be unconditionally log.warn, which
    // silently hid genuine Supabase/config failures from Sentry).
    const logAt = (isRateLimit || looksLikeMissingUser) ? log.warn : log.error;
    logAt("signin_otp_rejected", {
      message:              error.message,
      status,
      code,
      treatedAsMissingUser: looksLikeMissingUser,
      isRateLimit,
    });

    // Surface captcha failures BEFORE the missing-user mask so a spent/expired
    // token reads as "redo the challenge", not a silent fake-success.
    if (isSupabaseCaptchaError(error)) return { error: CAPTCHA_RETRY_MESSAGE, code: "captcha_failed" };
    if (looksLikeMissingUser) {
      // Identical to the success branch — anti-enumeration preserved.
      return {};
    }
    if (isRateLimit) {
      // Pull "X seconds" / "X minutes" out of the Supabase message so
      // the UI can show a precise countdown. Fall back to the raw text
      // if we can't parse a number.
      const secMatch  = error.message?.match(/(\d+)\s*seconds?/i);
      const minMatch  = error.message?.match(/(\d+)\s*minutes?/i);
      const retryAfterSec =
        secMatch ? parseInt(secMatch[1]!, 10)
        : minMatch ? parseInt(minMatch[1]!, 10) * 60
        : null;
      return {
        error: error.message ?? "Too many requests. Please try again in a moment.",
        code:  "rate_limited",
        retryAfterSec: retryAfterSec ?? undefined,
      };
    }
    return { error: "Something went wrong. Please try again." };
  }
  log.info("signin_otp_accepted");
  track(env, "magic_link_sent", { metadata: { surface: "signin" } });
  return {};
}

/**
 * Verify a 6-digit OTP code emailed to the user. Bypasses the PKCE
 * magic-link flow entirely — no cookie verifier required, no
 * email-scanner prefetch hazard, no cross-browser sensitivity.
 *
 * On success Supabase sets the session cookies via the same `setAll`
 * callback used by other auth flows. The client then redirects to the
 * normal post-login destination.
 */
// Inline schema — keeps schemas/api.ts focused on public DTOs while this
// internal action validates its own input.
// Supabase OTP length is project-configurable (current default for new
// projects is 8, older projects defaulted to 6). Accept 6–10 digits so a
// dashboard setting change doesn't break our verify path.
const otpSchema = z.object({
  email: z.string().email().max(254).transform((s) => s.toLowerCase()),
  token: z.string().regex(/^\d{6,10}$/, "Enter the numeric code from your email"),
});

export async function verifyOtpCode(input: { email: string; token: string }) {
  const parsed = otpSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid code format." };

  const { email, token } = parsed.data;

  // Same rate limits as the link-issuance path — bound to email to
  // prevent brute-forcing the 6-digit code (1e6 combos but only seconds
  // of try-time per token).
  const headerStore = await headers();
  const ip =
    headerStore.get("cf-connecting-ip") ??
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const env = await getEnvAsync();
  const ipLimit = await rateLimitKv(env.KV_CACHE, `otp_verify:ip:${ip}`, 20, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: headerStore.get("user-agent") });
    return { error: "Too many attempts. Please wait a few minutes." };
  }
  const emailLimit = await rateLimitKv(env.KV_CACHE, `otp_verify:email:${email}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!emailLimit.allowed) {
    return { error: "Too many attempts. Please wait a few minutes." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token,
    type: "email",
  });

  if (error || !data.session) {
    void detectFailedLoginBurst({ ip, userAgent: headerStore.get("user-agent") });
    return { error: "Code is invalid or has expired. Request a new one." };
  }

  // Success — the Supabase SDK already set the session cookies on the
  // response via setAll. Return ok; client navigates.
  return { ok: true };
}
