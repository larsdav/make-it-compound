"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import {
  createSessionNote,
  updateSessionNote,
  deleteSessionNote,
} from "@/lib/coach/session-notes";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.notes.actions" });

export type NoteFormState =
  | { ok: true }
  | { ok: false; error: string }
  | null;

// 2026-02-30 passes a regex; round-trip through Date to reject impossible dates.
const sessionDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, "Not a real calendar date");

const AddSchema = z.object({
  clientId:    z.string().uuid("Invalid client id"),
  note:        z.string().trim().min(1, "Note can't be empty").max(20_000, "Note must be 20,000 chars or fewer"),
  sessionDate,
});

const EditSchema = z.object({
  clientId:    z.string().uuid("Invalid client id"),
  noteId:      z.string().uuid("Invalid note id"),
  note:        z.string().trim().min(1, "Note can't be empty").max(20_000, "Note must be 20,000 chars or fewer").optional(),
  sessionDate: sessionDate.optional(),
});

const RemoveSchema = z.object({
  clientId: z.string().uuid("Invalid client id"),
  noteId:   z.string().uuid("Invalid note id"),
});

async function assertCoachOfClient(clientId: string): Promise<{ ok: true; coachId: string } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "You're not signed in." };
  const access = await assertCoachAccess(user.id, clientId);
  // Admin bypass cannot write session notes — privacy boundary.
  if (!access.ok || access.isAdminBypass) return { ok: false, error: "You don't have access to this client." };
  return { ok: true, coachId: user.id };
}

export async function addSessionNote(
  _prev: NoteFormState,
  formData: FormData,
): Promise<NoteFormState> {
  const parsed = AddSchema.safeParse({
    clientId:    formData.get("clientId"),
    note:        formData.get("note"),
    sessionDate: formData.get("sessionDate") ?? new Date().toISOString().slice(0, 10),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const auth = await assertCoachOfClient(parsed.data.clientId);
  if (!auth.ok) return auth;

  const result = await createSessionNote({
    coachId:     auth.coachId,
    clientId:    parsed.data.clientId,
    note:        parsed.data.note,
    sessionDate: parsed.data.sessionDate,
  });
  if (!result.ok) {
    log.error("create_session_note_failed", { coachId: auth.coachId, clientId: parsed.data.clientId, reason: result.error });
    return { ok: false, error: result.error ?? "Couldn't save the note — try again." };
  }

  void logCoachAccess({
    coachId:    auth.coachId,
    customerId: parsed.data.clientId,
    action:     "session_note.created",
    metadata:   { note_id: result.id, session_date: parsed.data.sessionDate },
  });
  void auditAction({
    userId:       auth.coachId,
    action:       "coach.session_note.created",
    resourceType: "session_note",
    resourceId:   result.id,
    success:      true,
  });
  revalidatePath(`/coach/clients/${parsed.data.clientId}`);
  revalidatePath(`/coach/clients/${parsed.data.clientId}/notes`);
  return { ok: true };
}

export async function editSessionNote(
  _prev: NoteFormState,
  formData: FormData,
): Promise<NoteFormState> {
  const noteRaw = formData.get("note");
  const dateRaw = formData.get("sessionDate");
  const parsed = EditSchema.safeParse({
    clientId:    formData.get("clientId"),
    noteId:      formData.get("noteId"),
    note:        typeof noteRaw === "string" ? noteRaw : undefined,
    sessionDate: typeof dateRaw === "string" && dateRaw ? dateRaw : undefined,
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const auth = await assertCoachOfClient(parsed.data.clientId);
  if (!auth.ok) return auth;

  const result = await updateSessionNote(auth.coachId, parsed.data.noteId, {
    note:        parsed.data.note,
    sessionDate: parsed.data.sessionDate,
  });
  if (!result.ok) {
    log.error("update_session_note_failed", { coachId: auth.coachId, noteId: parsed.data.noteId, reason: result.error });
    return { ok: false, error: result.error ?? "Couldn't update the note — try again." };
  }

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.session_note.updated",
    resourceType: "session_note",
    resourceId:   parsed.data.noteId,
    success:      true,
  });
  revalidatePath(`/coach/clients/${parsed.data.clientId}/notes`);
  return { ok: true };
}

export async function removeSessionNote(
  _prev: NoteFormState,
  formData: FormData,
): Promise<NoteFormState> {
  const parsed = RemoveSchema.safeParse({
    clientId: formData.get("clientId"),
    noteId:   formData.get("noteId"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const auth = await assertCoachOfClient(parsed.data.clientId);
  if (!auth.ok) return auth;

  const result = await deleteSessionNote(auth.coachId, parsed.data.noteId);
  if (!result.ok) {
    log.error("delete_session_note_failed", { coachId: auth.coachId, noteId: parsed.data.noteId, reason: result.error });
    return { ok: false, error: result.error ?? "Couldn't delete the note — try again." };
  }

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.session_note.deleted",
    resourceType: "session_note",
    resourceId:   parsed.data.noteId,
    success:      true,
  });
  revalidatePath(`/coach/clients/${parsed.data.clientId}/notes`);
  return { ok: true };
}
