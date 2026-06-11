/**
 * GET /api/sessions — the caller's active sessions (mobile mirror of
 * `getActiveSessionsForCurrentUser` in settings/sessions-actions.ts; both
 * read lib/sessions.listActiveSessionsForUser).
 *
 * Single-row revoke: DELETE /api/sessions/[id] (step-up gated).
 * Revoke-all-others: POST /api/sessions/revoke-others (step-up gated).
 *
 * `isCurrent` derives from the bearer token's `session_id` claim — the
 * cookie path's currentSupabaseSid equivalent.
 */

import { NextResponse } from "next/server";
import { getApiUser, getApiCallerSid } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { listActiveSessionsForUser } from "@/lib/sessions";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.sessions" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const [sessions, sid] = await Promise.all([
      listActiveSessionsForUser(env.DB_CORE, user.id),
      getApiCallerSid(),
    ]);
    return NextResponse.json({
      sessions: sessions.map((s) => ({
        id:           s.id,
        createdAt:    s.created_at,
        lastActiveAt: s.last_active_at,
        ip:           s.ip,
        deviceLabel:  s.device_label,
        userAgent:    s.user_agent,
        isCurrent:    sid !== null && s.supabase_sid === sid,
      })),
    });
  } catch (err) {
    log.error("list_failed", { userId: user.id, err });
    return serverError();
  }
}
