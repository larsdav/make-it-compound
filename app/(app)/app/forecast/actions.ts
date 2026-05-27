"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { getHouseholdKey } from "@/lib/household";

async function getUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  return user;
}

const createSchema = z.object({
  kind:         z.enum(["expense", "income"]),
  label:        z.string().trim().min(1).max(80),
  amountCents:  z.number().int().positive().max(100_000_000), // $1M cap
  occursOn:     z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  recurrence:   z.enum(["none", "monthly"]).default("none"),
  note:         z.string().trim().max(280).optional().nullable(),
});

export async function createPlannedEvent(input: z.infer<typeof createSchema>) {
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };

  const user = await getUser();
  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);

  const id = crypto.randomUUID();
  await env.DB_CORE.prepare(
    `INSERT INTO planned_cashflow_events
       (id, user_id, household_id, kind, label, amount_cents, occurs_on, recurrence, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id,
    user.id,
    householdId,
    parsed.data.kind,
    parsed.data.label,
    parsed.data.amountCents,
    parsed.data.occursOn,
    parsed.data.recurrence,
    parsed.data.note ?? null,
  ).run();

  void auditAction({
    userId:       user.id,
    action:       "planned_event.create",
    resourceType: "planned_event",
    resourceId:   id,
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
  return { id };
}

export async function deletePlannedEvent(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };

  const user = await getUser();
  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);

  const event = await env.DB_CORE.prepare(
    `SELECT kind, label, amount_cents FROM planned_cashflow_events
      WHERE id = ?
        AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))
      LIMIT 1`,
  ).bind(id, user.id, householdId)
   .first<{ kind: string; label: string; amount_cents: number }>();

  // Scope by user_id OR household_id so household members can delete each
  // other's planned events — same shared-resource pattern as goals.
  const result = await env.DB_CORE.prepare(
    `DELETE FROM planned_cashflow_events
      WHERE id = ?
        AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
  ).bind(id, user.id, householdId).run();

  if ((result.meta?.changes ?? 0) === 0) {
    return { error: "Not found" };
  }

  void auditAction({
    userId:       user.id,
    action:       "planned_event.delete",
    resourceType: "planned_event",
    resourceId:   id,
    success:      true,
    metadata:     event ? { kind: event.kind, label: event.label, amount_cents: event.amount_cents } : undefined,
  });

  revalidatePath("/app/forecast");
  return {};
}
