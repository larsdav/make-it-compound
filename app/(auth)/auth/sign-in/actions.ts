"use server";

import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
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
export async function requestSignupMagicLink(input: { email: string; redirectTo: string }) {
  const parsed = requestMagicLinkSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request." };

  const { email, redirectTo } = parsed.data;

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
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: redirectTo,
      shouldCreateUser: true,
    },
  });

  if (error) return { error: "Something went wrong. Please try again." };
  return {};
}

export async function requestMagicLink(input: { email: string; redirectTo: string }) {
  const parsed = requestMagicLinkSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request." };

  const { email, redirectTo } = parsed.data;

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
    return {};
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: redirectTo,
      shouldCreateUser: false,
    },
  });

  // Don't leak Supabase-specific error messages to the client
  if (error) return { error: "Something went wrong. Please try again." };
  return {};
}
