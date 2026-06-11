/**
 * GET  /api/coach/clients/[clientId]/action-items — coach's list for one client.
 * POST — assign a new action item.
 *
 * Mobile mirror of action-items.actions.ts (coach side); both call
 * lib/coach/action-items. Real connection required; admin bypass is
 * read-refused like session notes (coach-private workflow data).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import { listForCoach, create } from "@/lib/coach/action-items";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.action-items" });

async function coachOnly(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

const createSchema = z.object({
  title:   z.string().trim().min(1).max(200),
  detail:  z.string().trim().max(2000).optional().nullable(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  try {
    const items = await listForCoach(user.id, clientId);
    return NextResponse.json({ items });
  } catch (err) {
    log.error("list_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    const res = await create({
      coachId: user.id,
      clientId,
      title: parsed.data.title,
      detail: parsed.data.detail ?? null,
      dueDate: parsed.data.dueDate ?? null,
    });
    if (!res.ok) return badRequest(res.error);
    void auditAction({
      userId:       user.id,
      action:       "coach.action_item.created",
      resourceType: "coach_action_item",
      resourceId:   res.id,
      success:      true,
      metadata:     { client_id: clientId },
    });
    return NextResponse.json({ id: res.id }, { status: 201 });
  } catch (err) {
    log.error("create_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}
