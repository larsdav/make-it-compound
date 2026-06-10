/**
 * GET  /api/coach/clients/[clientId]/notes — list session notes (newest first)
 * POST /api/coach/clients/[clientId]/notes — create a note
 *
 * REST mirror of the web session-note Server Actions
 * (app/(coach)/coach/clients/[id]/notes/actions.ts) — both sides call the
 * same lib/coach/session-notes helpers, so validation limits (20k chars),
 * encryption-at-rest, audit, and access logging are identical.
 *
 * Privacy: session notes are coach-private. Admin bypass is refused for
 * BOTH read and write (the web actions refuse writes; the web notes page
 * 404s reads) — only the owning coach ever sees these.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { listSessionNotes, createSessionNote, getSessionNote } from "@/lib/coach/session-notes";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import type { SessionNotesResponse, SessionNoteCreateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.notes" });

// Same date rule as the web action — regex + round-trip to reject 2026-02-30.
const sessionDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Not a real calendar date");

async function assertOwningCoach(
  requesterId: string,
  clientId: string,
): Promise<boolean> {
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
  if (!(await assertOwningCoach(user.id, clientId))) return notFound();

  try {
    const notes = await listSessionNotes(user.id, clientId);
    const body = {
      notes: notes.map((n) => ({
        id:          n.id,
        clientId:    n.client_id,
        note:        n.note,
        sessionDate: n.session_date,
        createdAt:   n.created_at,
        updatedAt:   n.updated_at,
      })),
    } satisfies SessionNotesResponse;
    return jsonPrivate(body);
  } catch (err) {
    log.error("list_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}

const createSchema = z.object({
  note:        z.string().trim().min(1).max(20_000),
  sessionDate: sessionDateSchema.optional(),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await assertOwningCoach(user.id, clientId))) return notFound();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const sessionDate = parsed.data.sessionDate ?? new Date().toISOString().slice(0, 10);
  const result = await createSessionNote({
    coachId:  user.id,
    clientId,
    note:     parsed.data.note,
    sessionDate,
  });
  if (!result.ok || !result.id) {
    log.error("create_failed", { userId: user.id, clientId, reason: result.error });
    return serverError(result.error ?? "Internal server error");
  }

  void logCoachAccess({
    coachId:    user.id,
    customerId: clientId,
    action:     "session_note.created",
    metadata:   { note_id: result.id, session_date: sessionDate },
  });
  void auditAction({
    userId:       user.id,
    action:       "coach.session_note.created",
    resourceType: "session_note",
    resourceId:   result.id,
    success:      true,
  });

  const created = await getSessionNote(user.id, result.id);
  if (!created) return serverError();
  const body = {
    note: {
      id:          created.id,
      clientId:    created.client_id,
      note:        created.note,
      sessionDate: created.session_date,
      createdAt:   created.created_at,
      updatedAt:   created.updated_at,
    },
  } satisfies SessionNoteCreateResponse;
  return NextResponse.json(body, { status: 201 });
}
