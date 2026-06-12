"use server";

/**
 * Coach-side server actions for homework assignments. Mirrors the REST
 * routes under /api/coach/clients/[clientId]/assignments — both call
 * lib/coach/assignments. Admin bypass is write-refused like action items.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { assertCoachAccess } from "@/lib/coach/access";
import {
  createAssignment,
  updateAssignmentByCoach,
  dismissAssignmentByCoach,
  ASSIGNMENT_MAX_TITLE,
  ASSIGNMENT_MAX_BODY,
} from "@/lib/coach/assignments";
import { auditAction } from "@/lib/audit";

type Result = { ok: true; id?: string } | { ok: false; error: string };

async function authedCoach(customerId: string): Promise<{ coachId: string } | Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, customerId);
  if (!access.ok)           return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass) return { ok: false, error: "Admin view is read-only" };
  return { coachId: user.id };
}

const CreateSchema = z.object({
  customerId: z.string().uuid(),
  title:      z.string().trim().min(1).max(ASSIGNMENT_MAX_TITLE),
  body:       z.string().trim().max(ASSIGNMENT_MAX_BODY).optional(),
  dueDate:    z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function createAssignmentAction(input: {
  customerId: string;
  title:      string;
  body?:      string;
  dueDate?:   string | null;
}): Promise<Result> {
  const parsed = CreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };

  const auth = await authedCoach(parsed.data.customerId);
  if (!("coachId" in auth)) return auth;

  const res = await createAssignment({
    coachId:  auth.coachId,
    clientId: parsed.data.customerId,
    title:    parsed.data.title,
    body:     parsed.data.body ?? null,
    dueDate:  parsed.data.dueDate ?? null,
  });
  if (!res.ok) return res;

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.assignment.created",
    resourceType: "coach_assignment",
    resourceId:   res.id,
    success:      true,
    metadata:     { client_id: parsed.data.customerId },
  });
  revalidatePath(`/coach/clients/${parsed.data.customerId}`);
  return { ok: true, id: res.id };
}

export async function dismissAssignmentAction(input: {
  customerId:   string;
  assignmentId: string;
}): Promise<Result> {
  const auth = await authedCoach(input.customerId);
  if (!("coachId" in auth)) return auth;

  await dismissAssignmentByCoach(auth.coachId, input.assignmentId);
  void auditAction({
    userId:       auth.coachId,
    action:       "coach.assignment.dismissed",
    resourceType: "coach_assignment",
    resourceId:   input.assignmentId,
    success:      true,
  });
  revalidatePath(`/coach/clients/${input.customerId}`);
  return { ok: true };
}

export async function updateAssignmentAction(input: {
  customerId:   string;
  assignmentId: string;
  title?:       string;
  body?:        string;
  dueDate?:     string | null;
}): Promise<Result> {
  const auth = await authedCoach(input.customerId);
  if (!("coachId" in auth)) return auth;

  const res = await updateAssignmentByCoach({
    coachId:      auth.coachId,
    assignmentId: input.assignmentId,
    ...(input.title   !== undefined ? { title: input.title } : {}),
    ...(input.body    !== undefined ? { body: input.body } : {}),
    ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
  });
  if (!res.ok) return { ok: false, error: res.error ?? "Couldn't save" };

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.assignment.updated",
    resourceType: "coach_assignment",
    resourceId:   input.assignmentId,
    success:      true,
  });
  revalidatePath(`/coach/clients/${input.customerId}`);
  return { ok: true };
}
