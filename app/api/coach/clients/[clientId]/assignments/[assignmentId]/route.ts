/**
 * PATCH  /api/coach/clients/[clientId]/assignments/[assignmentId] — edit
 *        title/body/due date.
 * DELETE — soft-dismiss (hides from the client; never hard-deletes).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import {
  updateAssignmentByCoach,
  dismissAssignmentByCoach,
  ASSIGNMENT_MAX_TITLE,
  ASSIGNMENT_MAX_BODY,
} from "@/lib/coach/assignments";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.assignment-detail" });

async function coachOnly(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

const patchSchema = z.object({
  title:   z.string().trim().min(1).max(ASSIGNMENT_MAX_TITLE).optional(),
  body:    z.string().trim().max(ASSIGNMENT_MAX_BODY).optional().nullable(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string; assignmentId: string }> },
) {
  const { clientId, assignmentId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    const res = await updateAssignmentByCoach({
      coachId:      user.id,
      assignmentId,
      ...(parsed.data.title   !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.body    !== undefined ? { body: parsed.data.body } : {}),
      ...(parsed.data.dueDate !== undefined ? { dueDate: parsed.data.dueDate } : {}),
    });
    if (!res.ok) return badRequest(res.error ?? "Couldn't save");
    void auditAction({
      userId:       user.id,
      action:       "coach.assignment.updated",
      resourceType: "coach_assignment",
      resourceId:   assignmentId,
      success:      true,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("patch_failed", { coachId: user.id, assignmentId, err });
    return serverError();
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string; assignmentId: string }> },
) {
  const { clientId, assignmentId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  try {
    await dismissAssignmentByCoach(user.id, assignmentId);
    void auditAction({
      userId:       user.id,
      action:       "coach.assignment.dismissed",
      resourceType: "coach_assignment",
      resourceId:   assignmentId,
      success:      true,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("dismiss_failed", { coachId: user.id, assignmentId, err });
    return serverError();
  }
}
