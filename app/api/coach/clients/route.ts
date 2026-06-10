/**
 * GET /api/coach/clients
 *
 * The coach's connected-client roster with health enrichment — REST mirror
 * of the web coach dashboard (app/(coach)/coach/page.tsx) for the mobile
 * coach screens. Returns every active connection in one page
 * (`nextCursor` is reserved for future pagination and is always null today;
 * rosters are plan-capped at most at a few hundred clients).
 *
 * Gate: profiles.role must be 'coach' or 'admin' (same role claim the web
 * middleware checks). The roster itself is keyed by coach_connections, so a
 * coach only ever sees their own clients; `sessionsThisWeek` and
 * `lastSessionAt` come from the caller's own coach-private session notes.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { buildCoachRoster } from "@/lib/coach/roster";
import { logger } from "@/lib/log";
import type { CoachClientsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.clients" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const profile = await env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string }>();
    if (profile?.role !== "coach" && profile?.role !== "admin") {
      return forbidden();
    }

    const roster = await buildCoachRoster(user.id);
    const body = {
      clients:          roster.clients,
      sessionsThisWeek: roster.sessionsThisWeek,
      nextCursor:       null,
    } satisfies CoachClientsResponse;
    return jsonPrivate(body);
  } catch (err) {
    log.error("roster_failed", { userId: user.id, err });
    return serverError();
  }
}
