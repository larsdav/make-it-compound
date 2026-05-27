"use server";

/**
 * Coach-side server actions for coach_action_items.
 *
 * Every action re-runs assertCoachAccess so admin-bypass viewers can read
 * but a non-connected coach (or anyone else) bounces with a soft error
 * — same pattern as nudgeClient.
 *
 * Audit-logged: every write emits audit_log + coach_access_log so the
 * client can see exactly what was assigned, by whom, when (compliance).
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { auditAction } from "@/lib/audit";
import {
  create,
  updateByCoach,
  dismissByCoach,
  setStatusByCoach,
} from "@/lib/coach/action-items";

type ActionResult = { ok: true; id?: string } | { ok: false; error: string };

async function assertCoachWriter(customerId: string): Promise<
  | { ok: true; coachId: string; isAdminBypass: boolean }
  | { ok: false; error: string }
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const access = await assertCoachAccess(user.id, customerId);
  if (!access.ok) return { ok: false, error: "Client not connected" };

  // Admin bypass viewers should NOT be writing action items on a coach's
  // behalf — they can only view. Match the session-notes privacy boundary.
  if (access.isAdminBypass) return { ok: false, error: "Admin view is read-only for action items" };

  return { ok: true, coachId: user.id, isAdminBypass: false };
}

export async function createActionItem(input: {
  customerId: string;
  title:      string;
  detail?:    string;
  dueDate?:   string;
}): Promise<ActionResult> {
  const auth = await assertCoachWriter(input.customerId);
  if (!auth.ok) return auth;

  const res = await create({
    coachId:  auth.coachId,
    clientId: input.customerId,
    title:    input.title,
    detail:   input.detail ?? null,
    dueDate:  input.dueDate ?? null,
  });
  if (!res.ok) return { ok: false, error: res.error };

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.action_item.created",
    resourceType: "coach_action_item",
    resourceId:   res.id,
    success:      true,
    metadata:     { client_id: input.customerId, title: input.title, due_date: input.dueDate ?? null },
  });
  void logCoachAccess({
    coachId:    auth.coachId,
    customerId: input.customerId,
    action:     "action_item.create",
    metadata:   { item_id: res.id, title: input.title },
  });

  revalidatePath(`/coach/clients/${input.customerId}`);
  revalidatePath("/app");
  return { ok: true, id: res.id };
}

export async function updateActionItem(input: {
  customerId: string;
  itemId:     string;
  title?:     string;
  detail?:    string | null;
  dueDate?:   string | null;
}): Promise<ActionResult> {
  const auth = await assertCoachWriter(input.customerId);
  if (!auth.ok) return auth;

  const res = await updateByCoach({
    coachId: auth.coachId,
    itemId:  input.itemId,
    title:   input.title,
    detail:  input.detail,
    dueDate: input.dueDate,
  });
  if (!res.ok) return { ok: false, error: res.error ?? "update_failed" };

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.action_item.updated",
    resourceType: "coach_action_item",
    resourceId:   input.itemId,
    success:      true,
    metadata:     {
      client_id: input.customerId,
      ...(input.title    !== undefined && { title:    input.title }),
      ...(input.dueDate  !== undefined && { due_date: input.dueDate }),
    },
  });

  revalidatePath(`/coach/clients/${input.customerId}`);
  revalidatePath("/app");
  return { ok: true };
}

export async function dismissActionItem(input: {
  customerId: string;
  itemId:     string;
}): Promise<ActionResult> {
  const auth = await assertCoachWriter(input.customerId);
  if (!auth.ok) return auth;

  await dismissByCoach(auth.coachId, input.itemId);
  void auditAction({
    userId:       auth.coachId,
    action:       "coach.action_item.dismissed",
    resourceType: "coach_action_item",
    resourceId:   input.itemId,
    success:      true,
    metadata:     { client_id: input.customerId },
  });

  revalidatePath(`/coach/clients/${input.customerId}`);
  revalidatePath("/app");
  return { ok: true };
}

export async function setActionItemStatusByCoach(input: {
  customerId: string;
  itemId:     string;
  status:     "open" | "done";
}): Promise<ActionResult> {
  const auth = await assertCoachWriter(input.customerId);
  if (!auth.ok) return auth;

  await setStatusByCoach(auth.coachId, input.itemId, input.status);
  void auditAction({
    userId:       auth.coachId,
    action:       input.status === "done" ? "coach.action_item.completed" : "coach.action_item.reopened",
    resourceType: "coach_action_item",
    resourceId:   input.itemId,
    success:      true,
    metadata:     { client_id: input.customerId },
  });

  revalidatePath(`/coach/clients/${input.customerId}`);
  revalidatePath("/app");
  return { ok: true };
}
