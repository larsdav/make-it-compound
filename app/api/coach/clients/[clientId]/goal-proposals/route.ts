/**
 * GET  /api/coach/clients/[clientId]/goal-proposals — coach's proposals for
 *      one client (all statuses, newest first).
 * POST — propose a goal (client accepts/declines from their app).
 *
 * Mobile mirror of goal-proposals.actions.ts (coach side).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import { listForCoach, create } from "@/lib/coach/goal-proposals";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.goal-proposals" });

async function coachOnly(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

const createSchema = z.object({
  title:       z.string().trim().min(1).max(100),
  rationale:   z.string().trim().max(1000).optional().nullable(),
  targetCents: z.number().int().min(1).max(1_000_000_00_00),
  targetDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  emoji:       z.string().trim().max(8).optional().nullable(),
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
    const proposals = await listForCoach(user.id, clientId);
    return NextResponse.json({ proposals });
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
      rationale: parsed.data.rationale ?? null,
      targetCents: parsed.data.targetCents,
      targetDate: parsed.data.targetDate ?? null,
      emoji: parsed.data.emoji ?? null,
    });
    if (!res.ok) return badRequest(res.error);
    void auditAction({
      userId:       user.id,
      action:       "coach.goal_proposal.created",
      resourceType: "client",
      resourceId:   clientId,
      success:      true,
      metadata:     { proposal_id: res.id },
    });
    return NextResponse.json({ id: res.id }, { status: 201 });
  } catch (err) {
    log.error("create_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}
