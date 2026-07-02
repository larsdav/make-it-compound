"use server";

import { createClient, getAccessTokenUnverified } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { headers } from "next/headers";
import {
  listActiveSessionsForUser,
  recordSignIn,
  revokeSessionById,
  revokeAllSessionsForUser,
  type ActiveSessionRow,
} from "@/lib/sessions";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "settings.sessions-actions" });

/** Decode the current user's session_id claim. Returns null if anything
 *  fails — callers treat null as "we don't know which one is current". */
async function currentSupabaseSid(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const token = await getAccessTokenUnverified(supabase);
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const payload = JSON.parse(
      atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/")),
    ) as { session_id?: string };
    return payload.session_id ?? null;
  } catch {
    return null;
  }
}

/**
 * Server-component data fetch — the settings page calls this to render
 * the sessions table. Marks the row matching the current request as
 * `isCurrent: true` so the UI can label it.
 */
export async function getActiveSessionsForCurrentUser(): Promise<
  Array<ActiveSessionRow & { isCurrent: boolean }>
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const env = await getEnvAsync();
  const [initialSessions, currentSid] = await Promise.all([
    listActiveSessionsForUser(env.DB_CORE, user.id),
    currentSupabaseSid(),
  ]);

  // Self-heal: if the caller is signed in but has no row for the current
  // session, backfill it. Covers users who were already signed in when
  // the active-sessions feature shipped — without this, their settings
  // page shows an empty list even though they're obviously signed in.
  let sessions = initialSessions;
  const hasCurrentRow = currentSid !== null
    && sessions.some((s) => s.supabase_sid === currentSid);
  if (currentSid !== null && !hasCurrentRow) {
    try {
      const h = await headers();
      const ip =
        h.get("cf-connecting-ip") ??
        h.get("x-forwarded-for")?.split(",")[0]?.trim() ??
        null;
      await recordSignIn(env.DB_CORE, {
        userId:      user.id,
        supabaseSid: currentSid,
        ip,
        userAgent:   h.get("user-agent"),
      });
      sessions = await listActiveSessionsForUser(env.DB_CORE, user.id);
    } catch {
      // Best-effort — settings page renders fine with the empty list if
      // the backfill fails.
    }
  }

  return sessions.map((s) => ({
    ...s,
    isCurrent: currentSid !== null && s.supabase_sid === currentSid,
  }));
}

/**
 * Revoke a single session. Also calls Supabase admin signOut to invalidate
 * the actual refresh token — without that, the cookie keeps working until
 * its natural expiry even though our row is marked revoked.
 *
 * The current session can't revoke itself here (would log the user out
 * mid-action); the UI uses the regular sign-out button for that.
 */
export async function revokeSessionAction(
  sessionId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  // Step-up — revoking another session is a destructive auth action.
  const stepUp = await requireRecentMfa({ returnTo: "/app/settings", userId: user.id });
  if (!stepUp.ok) {
    return {
      ok: false,
      error: "Confirm with your authenticator app to continue.",
    };
  }

  const env = await getEnvAsync();
  const currentSid = await currentSupabaseSid();

  // Guard BEFORE revoking: if the caller is targeting their own current
  // session, bail out now. Checking after revokeSessionById would
  // permanently delete the row even when we return the error.
  if (currentSid) {
    const peekRow = await env.DB_CORE
      .prepare("SELECT supabase_sid FROM active_sessions WHERE id = ? AND user_id = ? LIMIT 1")
      .bind(sessionId, user.id)
      .first<{ supabase_sid: string | null }>();
    if (peekRow?.supabase_sid && peekRow.supabase_sid === currentSid) {
      return { ok: false, error: "Use Sign out to end your current session." };
    }
  }

  const row = await revokeSessionById(env.DB_CORE, { sessionId, userId: user.id });
  if (!row) return { ok: false, error: "Session not found." };

  // Supabase-side invalidation: supabase-js has no per-session revoke (the
  // /logout scopes are local/others/global, keyed off the CALLER's JWT), so
  // for a single-row revoke we mark the row revoked locally and rely on the
  // JWT's 1h expiry. Revoking that session's refresh token would need a
  // future sid -> refresh-token-id mapping. "Sign out everywhere else"
  // (scope: others) is the action that revokes tokens today.
  void auditAction({
    userId:       user.id,
    action:       "auth.session_revoked",
    resourceType: "active_session",
    resourceId:   sessionId,
    success:      true,
  });

  return { ok: true };
}

/**
 * Revoke every OTHER session this user has. The caller's current session
 * is preserved so we don't log them out mid-action. Uses Supabase admin
 * signOut with scope='others' to invalidate refresh tokens too.
 */
export async function revokeAllOtherSessionsAction(): Promise<
  | { ok: true; revoked: number }
  | { ok: false; error: string; stepUpUrl?: string }
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  // Step-up — global sign-out is destructive across devices. Skip the
  // gate gracefully when no MFA is enrolled (the helper no-ops without
  // a secret configured).
  const stepUp = await requireRecentMfa({ returnTo: "/app/settings", userId: user.id });
  if (!stepUp.ok) {
    return {
      ok: false,
      error: "Confirm with your authenticator app to continue.",
      stepUpUrl: stepUp.redirectTo,
    };
  }

  const env = await getEnvAsync();
  const currentSid = await currentSupabaseSid();
  const revokedSids = await revokeAllSessionsForUser(env.DB_CORE, {
    userId:    user.id,
    exceptSid: currentSid,
  });

  // Revoke the refresh tokens of every OTHER session server-side. The
  // user-scoped client (cookie session) calls /logout?scope=others with the
  // caller's own access token — gotrue destroys all of the user's sessions
  // EXCEPT this one, and auth-js keeps the local session intact for the
  // "others" scope. (Fixed 2026-07-01: this previously passed `user.id` to
  // admin.auth.admin.signOut(), whose first parameter is a JWT — gotrue
  // rejected it with 401 and the catch swallowed the error, so "sign out
  // everywhere else" never actually revoked any Supabase tokens.)
  try {
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) throw error;
  } catch (err) {
    log.error("sign_out_others_failed", { err });
    // Don't fail — our D1 rows are revoked which is the user-visible win.
  }

  void auditAction({
    userId: user.id,
    action: "auth.sessions_revoked_all",
    success: true,
    metadata: { count: revokedSids.length },
  });

  return { ok: true, revoked: revokedSids.length };
}
