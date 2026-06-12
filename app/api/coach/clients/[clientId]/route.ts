/**
 * GET /api/coach/clients/[clientId]
 *
 * One client's roster row + the most recent session-note preview — the
 * header data for the mobile coach client-dashboard screen. Budget rows and
 * transactions come from the sibling /budget and /transactions mirrors.
 *
 * Gate: requires a REAL active coach_connections row. Admin bypass is
 * intentionally NOT honored here (the web admin views clients through the
 * web UI; honoring bypass on mobile would also have to strip the
 * session-note fields — simpler and safer to 404).
 */

import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { buildCoachRoster } from "@/lib/coach/roster";
import { listSessionNotes } from "@/lib/coach/session-notes";
import { getSeatUsage, isSponsoredByCoach } from "@/lib/coach/sponsorship";
import { logger } from "@/lib/log";
import type { CoachClientDetailResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.client-detail" });

const PREVIEW_CHARS = 240;

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const [roster, notes, sponsoredSeat, seatUsage] = await Promise.all([
      buildCoachRoster(user.id),
      listSessionNotes(user.id, clientId, { limit: 1 }),
      isSponsoredByCoach(user.id, clientId).catch(() => false),
      getSeatUsage(user.id).catch(() => undefined),
    ]);
    const client = roster.clients.find((c) => c.clientId === clientId);
    if (!client) return notFound();

    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "client.view",
      metadata:   { route: "api/coach/clients/[clientId]" },
    });

    const latest = notes[0] ?? null;
    const body = {
      client,
      latestNote: latest
        ? {
            id:          latest.id,
            sessionDate: latest.session_date,
            preview:     latest.note.slice(0, PREVIEW_CHARS),
            createdAt:   latest.created_at,
          }
        : null,
      sponsoredSeat,
      seatUsage,
    } satisfies CoachClientDetailResponse;
    return jsonPrivate(body);
  } catch (err) {
    log.error("detail_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}
