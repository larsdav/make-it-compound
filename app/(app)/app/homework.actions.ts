"use server";

/**
 * Client-side server actions for coach homework (coach_assignments).
 *
 * The only mutations a client can make: flip status open<->done and write
 * their response note. The lib scopes by client_id so a malicious caller
 * passing an id they don't own gets a no-op. REST mirror:
 * PATCH /api/assignments/[id].
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import {
  setAssignmentStatusByClient,
  setAssignmentNoteByClient,
} from "@/lib/coach/assignments";
import { auditAction } from "@/lib/audit";

type ActionResult = { ok: true } | { ok: false; error: string };

export async function clientSetAssignmentStatus(input: {
  assignmentId: string;
  status: "open" | "done";
}): Promise<ActionResult> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  await setAssignmentStatusByClient(user.id, input.assignmentId, input.status);

  void auditAction({
    userId:       user.id,
    action:       input.status === "done" ? "client.assignment.completed" : "client.assignment.reopened",
    resourceType: "coach_assignment",
    resourceId:   input.assignmentId,
    success:      true,
  });

  revalidatePath("/app");
  return { ok: true };
}

export async function clientSetAssignmentNote(input: {
  assignmentId: string;
  note: string;
}): Promise<ActionResult> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const res = await setAssignmentNoteByClient(user.id, input.assignmentId, input.note);
  if (!res.ok) return { ok: false, error: res.error ?? "Couldn't save your note. Try again." };

  void auditAction({
    userId:       user.id,
    action:       "client.assignment.note_updated",
    resourceType: "coach_assignment",
    resourceId:   input.assignmentId,
    success:      true,
  });

  revalidatePath("/app");
  return { ok: true };
}
