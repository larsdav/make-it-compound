"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import {
  createSessionNote,
  updateSessionNote,
  deleteSessionNote,
} from "@/lib/coach/session-notes";
import { auditAction } from "@/lib/audit";

async function assertCoachOfClient(clientId: string): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  const access = await assertCoachAccess(user.id, clientId);
  // Admin bypass cannot write session notes — privacy boundary.
  if (!access.ok || access.isAdminBypass) throw new Error("Unauthorized");
  return user.id;
}

export async function addSessionNote(formData: FormData): Promise<void> {
  const clientId   = String(formData.get("clientId")    ?? "");
  const note       = String(formData.get("note")        ?? "");
  const sessionDate = String(formData.get("sessionDate") ?? new Date().toISOString().slice(0, 10));
  if (!clientId) throw new Error("Missing clientId");

  const coachId = await assertCoachOfClient(clientId);
  const result  = await createSessionNote({ coachId, clientId, note, sessionDate });
  if (!result.ok) throw new Error(result.error ?? "create_failed");

  void logCoachAccess({
    coachId,
    customerId: clientId,
    action:     "session_note.created",
    metadata:   { note_id: result.id, session_date: sessionDate },
  });
  void auditAction({
    userId:       coachId,
    action:       "coach.session_note.created",
    resourceType: "session_note",
    resourceId:   result.id,
    success:      true,
  });
  revalidatePath(`/coach/clients/${clientId}`);
  revalidatePath(`/coach/clients/${clientId}/notes`);
}

export async function editSessionNote(formData: FormData): Promise<void> {
  const clientId    = String(formData.get("clientId") ?? "");
  const noteId      = String(formData.get("noteId")   ?? "");
  const note        = formData.get("note");
  const sessionDate = formData.get("sessionDate");
  if (!clientId || !noteId) throw new Error("Missing identifiers");

  const coachId = await assertCoachOfClient(clientId);
  const result  = await updateSessionNote(coachId, noteId, {
    note:        typeof note === "string" ? note : undefined,
    sessionDate: typeof sessionDate === "string" ? sessionDate : undefined,
  });
  if (!result.ok) throw new Error(result.error ?? "update_failed");

  void auditAction({
    userId:       coachId,
    action:       "coach.session_note.updated",
    resourceType: "session_note",
    resourceId:   noteId,
    success:      true,
  });
  revalidatePath(`/coach/clients/${clientId}/notes`);
}

export async function removeSessionNote(formData: FormData): Promise<void> {
  const clientId = String(formData.get("clientId") ?? "");
  const noteId   = String(formData.get("noteId")   ?? "");
  if (!clientId || !noteId) throw new Error("Missing identifiers");

  const coachId = await assertCoachOfClient(clientId);
  const result  = await deleteSessionNote(coachId, noteId);
  if (!result.ok) throw new Error(result.error ?? "delete_failed");

  void auditAction({
    userId:       coachId,
    action:       "coach.session_note.deleted",
    resourceType: "session_note",
    resourceId:   noteId,
    success:      true,
  });
  revalidatePath(`/coach/clients/${clientId}/notes`);
}
