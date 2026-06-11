/**
 * GET /api/coach/clients/[clientId]/cadence — the meeting cadence row.
 * PUT — upsert cadence (+ optional next session timestamp).
 *
 * Mobile mirror of cadence.actions.ts; both call lib/coach/cadence.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import { getCadence, upsertCadence } from "@/lib/coach/cadence";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.cadence" });

const putSchema = z.object({
  cadence:       z.enum(["weekly", "biweekly", "monthly", "quarterly", "off"]),
  nextSessionAt: z.string().datetime().optional().nullable(),
});

async function coachOnly(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  try {
    const cadence = await getCadence(user.id, clientId);
    return NextResponse.json({ cadence });
  } catch (err) {
    log.error("get_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    const res = await upsertCadence({
      coachId: user.id,
      clientId,
      cadence: parsed.data.cadence,
      nextSessionAt: parsed.data.nextSessionAt ?? null,
    });
    if (!res.ok) return badRequest(res.error ?? "Invalid cadence");
    void auditAction({
      userId:       user.id,
      action:       "coach.cadence.updated",
      resourceType: "client",
      resourceId:   clientId,
      success:      true,
      metadata:     { cadence: parsed.data.cadence },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("put_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}
