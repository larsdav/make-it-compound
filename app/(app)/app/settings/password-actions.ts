"use server";

import { createClient as createBareClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/auth/server";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimitKv } from "@/lib/rate-limit";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";
import { accountPasswordSchema } from "@/lib/auth/password-schema";
import { isPasswordPwned, BREACHED_PASSWORD_MESSAGE } from "@/lib/auth/pwned-password";

/**
 * Set or change the account password (Settings → Security).
 *
 * Magic link stays the default sign-in; a password is an OPTIONAL second
 * door (POST /auth/password) for users tired of the email round-trip.
 * There is deliberately no "forgot password" email flow — recovery is
 * "sign in with a link, then set a new password here", which leaves
 * nothing extra to phish.
 *
 * Step-up gated like the other security mutations: binding a new
 * credential to the account is as sensitive as swapping the TOTP factor.
 *
 * CHANGING an existing password additionally requires the current one
 * (verified against Supabase via a throwaway non-cookie client so our
 * session is untouched). Whether a password exists is tracked in
 * `user_metadata.has_password`, stamped by this action (and by
 * password-mode signup) — the policy + checklist live in
 * lib/auth/password-policy.ts (canonical: packages/shared/utils/password.ts).
 */

export async function setPasswordAction(input: {
  password: string;
  currentPassword?: string;
}): Promise<
  | { ok: true }
  | { ok: false; error: string; stepUpUrl?: string }
> {
  const parsed = accountPasswordSchema.safeParse(input.password);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid password." };
  }

  // Reject known-breached passwords (HIBP k-anonymity, fail-open).
  if (await isPasswordPwned(parsed.data)) {
    return { ok: false, error: BREACHED_PASSWORD_MESSAGE };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email) return { ok: false, error: "Not signed in." };

  const stepUp = await requireRecentMfa({ returnTo: "/app/settings/security", userId: user.id });
  if (!stepUp.ok) {
    return {
      ok: false,
      error: "Confirm with your authenticator app to continue.",
      stepUpUrl: stepUp.redirectTo,
    };
  }

  // Changing an existing password requires proving knowledge of the current
  // one. (Users whose flag predates the has_password stamp skip this once;
  // the stamp below closes that on their next change.)
  const hasPassword = user.user_metadata?.has_password === true;
  if (hasPassword) {
    const current = input.currentPassword ?? "";
    if (!current) {
      return { ok: false, error: "Enter your current password to change it." };
    }

    // Brute-force guard — this verification is a password oracle.
    const env = await getEnvAsync();
    const limit = await rateLimitKv(
      env.KV_CACHE,
      `pwd_verify:user:${user.id}`,
      5,
      AUTH_RATE_LIMIT_WINDOW_MS,
    );
    if (!limit.allowed) {
      return { ok: false, error: "Too many attempts. Please wait a few minutes and try again." };
    }

    // Verify on a throwaway client: signing in on the cookie client would
    // rotate this browser's session mid-action.
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anonKey) {
      return { ok: false, error: "Couldn't verify your current password. Try again later." };
    }
    const bare = createBareClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error: verifyError } = await bare.auth.signInWithPassword({
      email: user.email,
      password: current,
    });
    if (verifyError) {
      void auditAction({ userId: user.id, action: "auth.password_set", success: false });
      return { ok: false, error: "Current password is incorrect." };
    }
  }

  const { error } = await supabase.auth.updateUser({
    password: parsed.data,
    // Stamp that a password now exists — future changes require the current
    // one. Same flag is set by password-mode signup.
    data: { has_password: true },
  });
  if (error) {
    // Supabase enforces its own minimum + same-password rules; surface a
    // friendly constant rather than the provider message.
    return { ok: false, error: "Couldn't set the password. Pick a different one and try again." };
  }

  void auditAction({
    userId:  user.id,
    action:  "auth.password_set",
    success: true,
  });

  return { ok: true };
}
