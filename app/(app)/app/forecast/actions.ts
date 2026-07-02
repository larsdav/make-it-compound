"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { requireRequestUser } from "@/lib/auth/request-user";
import {
  plannedEventCreateSchema,
  PLANNED_EVENT_CAP,
  dbCreatePlannedEvent,
  dbDeletePlannedEvent,
} from "@/lib/mutations/planned-events";

// Validation, the event cap, and the household-scoped SQL live in the shared
// helper (lib/mutations/planned-events.ts) — the SAME write path the mobile
// REST mirrors (POST/DELETE /api/forecast/planned-events) call, per the
// web↔mobile parity contract. This action owns only the web concerns:
// user-facing error copy, audit, and revalidatePath.

export async function createPlannedEvent(input: z.infer<typeof plannedEventCreateSchema>) {
  const parsed = plannedEventCreateSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };

  const user = await requireRequestUser();
  const env = await getEnvAsync();

  const result = await dbCreatePlannedEvent(user.id, env, parsed.data);
  if (!result.ok) {
    return { error: `You can have at most ${PLANNED_EVENT_CAP} planned events. Delete one to add another.` };
  }

  void auditAction({
    userId:       user.id,
    action:       "planned_event.create",
    resourceType: "planned_event",
    resourceId:   result.id,
    success:      true,
    metadata:     {
      kind:         parsed.data.kind,
      label:        parsed.data.label,
      amount_cents: parsed.data.amountCents,
      occurs_on:    parsed.data.occursOn,
      recurrence:   parsed.data.recurrence,
    },
  });

  revalidatePath("/app/forecast");
  return { id: result.id };
}

export async function deletePlannedEvent(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };

  const user = await requireRequestUser();
  const env = await getEnvAsync();

  const result = await dbDeletePlannedEvent(user.id, env, id);
  if (!result.ok) {
    return { error: "Not found" };
  }

  void auditAction({
    userId:       user.id,
    action:       "planned_event.delete",
    resourceType: "planned_event",
    resourceId:   id,
    success:      true,
    metadata:     result.event
      ? { kind: result.event.kind, label: result.event.label, amount_cents: result.event.amount_cents }
      : undefined,
  });

  revalidatePath("/app/forecast");
  return {};
}
