/**
 * GET  /api/coach/clients/[clientId]/assignments — coach's homework list.
 * POST — assign new homework (title + markdown body + optional due date).
 *
 * Mobile mirror of assignments.actions.ts (coach side); both call
 * lib/coach/assignments. Real connection required; admin bypass is refused
 * (coach-private workflow data, same boundary as action items).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import {
  listAssignmentsForCoach,
  createAssignment,
  ASSIGNMENT_MAX_TITLE,
  ASSIGNMENT_MAX_BODY,
} from "@/lib/coach/assignments";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { AssignmentsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.assignments" });

async function coachOnly(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

const createSchema = z.object({
  title:   z.string().trim().min(1).max(ASSIGNMENT_MAX_TITLE),
  body:    z.string().trim().max(ASSIGNMENT_MAX_BODY).optional().nullable(),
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
    const body: AssignmentsResponse = {
      assignments: await listAssignmentsForCoach(user.id, clientId),
    };
    return NextResponse.json(body);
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
    const res = await createAssignment({
      coachId:  user.id,
      clientId,
      title:    parsed.data.title,
      body:     parsed.data.body ?? null,
      dueDate:  parsed.data.dueDate ?? null,
    });
    if (!res.ok) return badRequest(res.error);
    void auditAction({
      userId:       user.id,
      action:       "coach.assignment.created",
      resourceType: "coach_assignment",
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
