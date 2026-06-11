/**
 * PATCH  /api/coach/clients/[clientId]/action-items/[itemId] — edit fields
 *        and/or flip status (open|done).
 * DELETE — dismiss (terminal).
 *
 * Mobile mirror of the coach-side action-items actions; same lib helpers.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import { updateByCoach, setStatusByCoach, dismissByCoach } from "@/lib/coach/action-items";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.action-items.item" });

async function coachOnly(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

const patchSchema = z.object({
  title:   z.string().trim().min(1).max(200).optional(),
  detail:  z.string().trim().max(2000).optional().nullable(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  status:  z.enum(["open", "done"]).optional(),
});

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string; itemId: string }> },
) {
  const { clientId, itemId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const input = parsed.data;

  try {
    if (input.title !== undefined || input.detail !== undefined || input.dueDate !== undefined) {
      const res = await updateByCoach({
        coachId: user.id,
        itemId,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.detail !== undefined ? { detail: input.detail } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
      });
      if (!res.ok) return badRequest(res.error ?? "Update failed");
    }
    if (input.status !== undefined) {
      await setStatusByCoach(user.id, itemId, input.status);
    }
    void auditAction({
      userId:       user.id,
      action:       "coach.action_item.updated",
      resourceType: "coach_action_item",
      resourceId:   itemId,
      success:      true,
      metadata:     { client_id: clientId },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("patch_failed", { coachId: user.id, itemId, err });
    return serverError();
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string; itemId: string }> },
) {
  const { clientId, itemId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  try {
    await dismissByCoach(user.id, itemId);
    void auditAction({
      userId:       user.id,
      action:       "coach.action_item.dismissed",
      resourceType: "coach_action_item",
      resourceId:   itemId,
      success:      true,
      metadata:     { client_id: clientId },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("dismiss_failed", { coachId: user.id, itemId, err });
    return serverError();
  }
}
