/**
 * PATCH /api/assignments/[id] — the CLIENT side of homework:
 *   { status: "open" | "done" }  — flip completion
 *   { clientNote: string }       — write/replace the response note
 * Both scoped strictly by client_id; a client can never touch another
 * user's assignment or any coach-owned field.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import {
  setAssignmentStatusByClient,
  setAssignmentNoteByClient,
  ASSIGNMENT_MAX_NOTE,
} from "@/lib/coach/assignments";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.assignments.detail" });

const patchSchema = z.object({
  status:     z.enum(["open", "done"]).optional(),
  clientNote: z.string().max(ASSIGNMENT_MAX_NOTE).optional(),
}).refine((d) => d.status !== undefined || d.clientNote !== undefined, {
  message: "Provide status or clientNote",
});

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    if (parsed.data.status !== undefined) {
      await setAssignmentStatusByClient(user.id, id, parsed.data.status);
      void auditAction({
        userId:       user.id,
        action:       parsed.data.status === "done" ? "client.assignment.completed" : "client.assignment.reopened",
        resourceType: "coach_assignment",
        resourceId:   id,
        success:      true,
      });
    }
    if (parsed.data.clientNote !== undefined) {
      const res = await setAssignmentNoteByClient(user.id, id, parsed.data.clientNote);
      if (!res.ok) return badRequest(res.error ?? "Couldn't save note");
      void auditAction({
        userId:       user.id,
        action:       "client.assignment.note_updated",
        resourceType: "coach_assignment",
        resourceId:   id,
        success:      true,
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("patch_failed", { userId: user.id, assignmentId: id, err });
    return serverError();
  }
}
