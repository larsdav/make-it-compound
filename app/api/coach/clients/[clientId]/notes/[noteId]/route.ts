/**
 * PATCH  /api/coach/clients/[clientId]/notes/[noteId] — edit body/date
 * DELETE /api/coach/clients/[clientId]/notes/[noteId] — delete
 *
 * REST mirror of editSessionNote/removeSessionNote in the web notes actions
 * — same lib/coach/session-notes helpers (coach_id-filtered SQL means a
 * coach can only ever touch their own notes), same audit actions, same
 * admin-bypass refusal.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { assertCoachAccess } from "@/lib/coach/access";
import { updateSessionNote, deleteSessionNote, getSessionNote } from "@/lib/coach/session-notes";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.notes.detail" });

const sessionDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Not a real calendar date");

const patchSchema = z.object({
  note:        z.string().trim().min(1).max(20_000).optional(),
  sessionDate: sessionDateSchema.optional(),
});

type Ctx = { params: Promise<{ clientId: string; noteId: string }> };

async function assertOwningCoach(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { clientId, noteId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await assertOwningCoach(user.id, clientId))) return notFound();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const result = await updateSessionNote(user.id, noteId, {
    note:        parsed.data.note,
    sessionDate: parsed.data.sessionDate,
  });
  if (!result.ok) {
    log.error("update_failed", { userId: user.id, noteId, reason: result.error });
    return serverError(result.error ?? "Internal server error");
  }

  void auditAction({
    userId:       user.id,
    action:       "coach.session_note.updated",
    resourceType: "session_note",
    resourceId:   noteId,
    success:      true,
  });

  const updated = await getSessionNote(user.id, noteId);
  if (!updated) return notFound();
  return NextResponse.json({
    note: {
      id:          updated.id,
      clientId:    updated.client_id,
      note:        updated.note,
      sessionDate: updated.session_date,
      createdAt:   updated.created_at,
      updatedAt:   updated.updated_at,
    },
  });
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const { clientId, noteId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await assertOwningCoach(user.id, clientId))) return notFound();

  const result = await deleteSessionNote(user.id, noteId);
  if (!result.ok) {
    log.error("delete_failed", { userId: user.id, noteId, reason: result.error });
    return serverError(result.error ?? "Internal server error");
  }

  void auditAction({
    userId:       user.id,
    action:       "coach.session_note.deleted",
    resourceType: "session_note",
    resourceId:   noteId,
    success:      true,
  });
  return new NextResponse(null, { status: 204 });
}
