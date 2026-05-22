"use server";

import { z } from "zod";
import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimit } from "@/lib/rate-limit";
import { detectFailedLoginBurst } from "@/lib/anomaly";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";
import { requestMagicLinkSchema } from "@/schemas/api";

/**
 * Self-serve signup: send a magic link to a new email. Unlike requestMagicLink
 * below, this allows Supabase to create a brand-new auth user via
 * shouldCreateUser=true. The trial-bootstrap fires in /auth/callback after
 * first sign-in.
 *
 * Same rate limits as sign-in. Returns silently on rate-limit to avoid
 * leaking which emails were attempted.
 */
export async function requestSignupMagicLink(input: { email: string; redirectTo: string; captchaToken?: string }) {
  const parsed = requestMagicLinkSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request." };

  const { email, redirectTo, captchaToken } = parsed.data;

  const headerStore = await headers();
  const ip =
    headerStore.get("cf-connecting-ip") ??
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const ipLimit = rateLimit(`signup:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: headerStore.get("user-agent") });
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  const emailLimit = rateLimit(`signup:email:${email.toLowerCase()}`, 5, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!emailLimit.allowed) {
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  const supabase = await createClient();
  console.log("[signup] calling signInWithOtp", {
    emailPrefix:   email.slice(0, 3),
    hasCaptcha:    Boolean(captchaToken),
    redirectHost:  (() => { try { return new URL(redirectTo).host; } catch { return "invalid"; } })(),
  });
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: redirectTo,
      shouldCreateUser: true,
      ...(captchaToken ? { captchaToken } : {}),
    },
  });

  if (error) {
    console.error("[signup] signInWithOtp rejected:", {
      message: error.message,
      status:  (error as { status?: number }).status ?? null,
      code:    (error as { code?: string }).code ?? null,
    });
    return { error: "Something went wrong. Please try again." };
  }
  console.log("[signup] signInWithOtp accepted");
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

  const ipLimit = rateLimit(`signin:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: (await headers()).get("user-agent") });
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  // Rate limit by email — max 5 magic links per email per 15 min
  const emailLimit = rateLimit(`signin:email:${email.toLowerCase()}`, 5, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!emailLimit.allowed) {
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  // Existing-user check stays on Supabase auth (we still own that surface).
  // Invite lookup moves to D1.
  const admin = createAdminClient();
  const env = await getEnvAsync();

  const [{ data: authUsers }, invite] = await Promise.all([
    admin.auth.admin.listUsers({ perPage: 1000 }),
    env.DB_CORE
      .prepare(
        "SELECT id FROM invites " +
        "WHERE email = ? AND redeemed_at IS NULL AND expires_at > ? LIMIT 1",
      )
      .bind(email.toLowerCase(), new Date().toISOString())
      .first<{ id: string }>(),
  ]);

  const existingUser = authUsers?.users.some(
    u => u.email?.toLowerCase() === email.toLowerCase()
  );

  // Return identical empty success response whether the email exists or not —
  // prevents account enumeration via timing or response differences.
  if (!existingUser && !invite) {
    // Log so the silent no-op is visible in wrangler tail. This was the
    // top "looks sent, nothing happens" diagnostic gap during testing —
    // a fresh email returned success-shaped but never hit Supabase.
    console.warn("[sign-in] silently dropped — email has no Supabase user", {
      emailPrefix: email.slice(0, 3),  // don't log full PII
      totalUsersScanned: authUsers?.users.length ?? 0,
    });
    return {};
  }

  const supabase = await createClient();
  console.log("[sign-in] calling signInWithOtp", { emailPrefix: email.slice(0, 3) });
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: redirectTo,
      shouldCreateUser: false,
      ...(captchaToken ? { captchaToken } : {}),
    },
  });

  // Don't leak Supabase-specific error messages to the client. Log the
  // actual reason for tail-based debugging — invalid captcha, rate limit,
  // and SMTP failures all surface here as a generic 'Something went
  // wrong' to the user.
  if (error) {
    console.error("[sign-in] signInWithOtp rejected:", {
      message: error.message,
      status:  (error as { status?: number }).status ?? null,
      code:    (error as { code?: string }).code ?? null,
    });
    return { error: "Something went wrong. Please try again." };
  }
  console.log("[sign-in] signInWithOtp accepted");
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

  const ipLimit = rateLimit(`otp_verify:ip:${ip}`, 20, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: headerStore.get("user-agent") });
    return { error: "Too many attempts. Please wait a few minutes." };
  }
  const emailLimit = rateLimit(`otp_verify:email:${email}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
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
