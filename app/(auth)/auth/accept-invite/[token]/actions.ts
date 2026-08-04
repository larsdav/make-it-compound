"use server";

import { z } from "zod";
import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimitKv } from "@/lib/rate-limit";
import { detectFailedLoginBurst } from "@/lib/anomaly";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";
import { isSupabaseCaptchaError, CAPTCHA_RETRY_MESSAGE } from "@/lib/turnstile";
import { sha256Hex } from "@/lib/crypto";
import { logger } from "@/lib/log";
import { parseRetryAfterSeconds, isSupabaseRateLimitError } from "@/lib/auth/rate-limit";
import { authRateLimitMessage } from "@/lib/errors/messages";

const log = logger.child({ module: "auth.accept-invite.actions" });

/**
 * Send the invite-acceptance magic link — SERVER side.
 *
 * Why this exists: the accept-invite form used to call
 * `supabase.auth.signInWithOtp({ captchaToken })` directly from the
 * browser with NO app-side rate limit — an open email-send / enumeration
 * surface. This server action closes it with the same controls as the
 * sign-in / signup paths (KV rate limits + a server-side re-validation of
 * the invite itself), and forwards the Turnstile token to Supabase's
 * native CAPTCHA via options.captchaToken (see auth/sign-in/actions.ts for
 * why the token is verified by Supabase, not redeemed app-side).
 */
const inputSchema = z.object({
  token: z.string().min(1).max(256),
  // Same-origin redirect target, built by the client from window.location.
  redirectTo: z.string().url(),
  captchaToken: z.string().min(1).max(4000).optional(),
});

interface InviteRow {
  id: string;
  email: string;
  expires_at: string;
  redeemed_at: string | null;
}

export async function requestInviteMagicLink(input: {
  token: string;
  redirectTo: string;
  captchaToken?: string;
}): Promise<{ ok?: true; error?: string }> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request." };
  const { token, redirectTo, captchaToken } = parsed.data;

  const headerStore = await headers();
  const ip =
    headerStore.get("cf-connecting-ip") ??
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  // Pin the redirect to the request's own origin — never let a client send
  // a magic link that lands on a foreign host (open-redirect / token theft).
  const reqOrigin = headerStore.get("origin");
  if (reqOrigin) {
    try {
      if (new URL(redirectTo).origin !== new URL(reqOrigin).origin) {
        return { error: "Invalid request." };
      }
    } catch {
      return { error: "Invalid request." };
    }
  }

  const env = await getEnvAsync();

  // Rate limit — mirror the sign-in path (10/IP, 5/email per window).
  const ipLimit = await rateLimitKv(env.KV_CACHE, `invite:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!ipLimit.allowed) {
    void detectFailedLoginBurst({ ip, userAgent: headerStore.get("user-agent") });
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  // Captcha verified by Supabase native CAPTCHA via options.captchaToken (see
  // sign-in actions) — the single-use token is forwarded to Supabase, never
  // redeemed app-side. The invite re-validation + KV rate limits below are the
  // app-layer controls.

  // Re-validate the invite SERVER-side. The page already checked it, but the
  // form POST is a separate request — re-fetch so a since-expired / redeemed
  // / tampered token can't trigger a send. `invites.token` stores the hash.
  const tokenHash = await sha256Hex(token);
  const invite = await env.DB_CORE
    .prepare("SELECT id, email, expires_at, redeemed_at FROM invites WHERE token = ? LIMIT 1")
    .bind(tokenHash)
    .first<InviteRow>();

  const redeemable =
    !!invite &&
    !invite.redeemed_at &&
    new Date(invite.expires_at) > new Date();
  if (!redeemable) {
    return { error: "This invitation is no longer valid. Ask for a fresh one." };
  }

  const emailLimit = await rateLimitKv(env.KV_CACHE, `invite:email:${invite.email.toLowerCase()}`, 5, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!emailLimit.allowed) {
    return { error: "Too many requests. Please wait a few minutes and try again." };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email: invite.email,
    options: {
      emailRedirectTo: redirectTo,
      // The valid, unredeemed invite IS the authorization to create the
      // account — the invited address may not have signed up before.
      shouldCreateUser: true,
      captchaToken,
    },
  });

  if (error) {
    const status = (error as { status?: number }).status ?? null;
    const code = (error as { code?: string }).code ?? null;
    const isRateLimit = isSupabaseRateLimitError(error);
    log.warn("invite_otp_rejected", { message: error.message, status, code, isRateLimit });
    if (isRateLimit) {
      // This branch never parsed the wait, so it showed Supabase's raw string
      // ("email rate limit exceeded") with no retry guidance at all.
      const retryAfterSec = parseRetryAfterSeconds(error.message);
      return { error: authRateLimitMessage(retryAfterSec) };
    }
    if (isSupabaseCaptchaError(error)) return { error: CAPTCHA_RETRY_MESSAGE };
    return { error: "Couldn't send the sign-in link. Please try again or contact support." };
  }

  return { ok: true };
}
