"use server";

import { z } from "zod";
import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimitKv } from "@/lib/rate-limit";
import { detectFailedLoginBurst } from "@/lib/anomaly";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { sha256Hex } from "@/lib/crypto";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.accept-invite.actions" });

/**
 * Send the invite-acceptance magic link — SERVER side.
 *
 * Why this exists: the accept-invite form used to call
 * `supabase.auth.signInWithOtp({ captchaToken })` directly from the
 * browser, on the assumption that Supabase verifies the Turnstile token
 * natively. That assumption is false — the Supabase project's native
 * CAPTCHA is intentionally OFF (so the native app, which can't render a
 * widget, can sign in), and web auth instead verifies Turnstile in our
 * own server code (see auth/sign-in/actions.ts). Without this route the
 * accept-invite magic-link endpoint had NO captcha and NO app-side rate
 * limit — an open email-send / enumeration surface. This closes it with
 * the same controls as the sign-in / signup paths, plus a server-side
 * re-validation of the invite itself.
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

  // App-layer captcha — Supabase native CAPTCHA is off (see sign-in actions).
  // Fails closed in production if the secret is missing.
  const captcha = await verifyTurnstileToken(captchaToken, env.TURNSTILE_SECRET_KEY, ip);
  if (!captcha.ok) {
    log.warn("invite_captcha_failed", { codes: captcha.codes });
    return { error: captcha.error };
  }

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
    },
  });

  if (error) {
    const status = (error as { status?: number }).status ?? null;
    const code = (error as { code?: string }).code ?? null;
    const isRateLimit =
      status === 429 ||
      code === "over_email_send_rate_limit" ||
      code === "over_request_rate_limit" ||
      /for security purposes/i.test(error.message ?? "");
    log.warn("invite_otp_rejected", { message: error.message, status, code, isRateLimit });
    if (isRateLimit) {
      return { error: error.message ?? "Too many requests. Please try again in a moment." };
    }
    return { error: "Couldn't send the sign-in link. Please try again or contact support." };
  }

  return { ok: true };
}
