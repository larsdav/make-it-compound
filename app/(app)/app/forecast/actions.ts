"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { getHouseholdKey } from "@/lib/household";
import { requireRequestUser } from "@/lib/auth/request-user";

// 2026-02-30 passes a regex; reject impossible dates by round-tripping.
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, "Not a real calendar date");

const createSchema = z.object({
  kind:         z.enum(["expense", "income"]),
  label:        z.string().trim().min(1).max(80),
  amountCents:  z.number().int().positive().max(100_000_000), // $1M cap
  occursOn:     isoDate,
  recurrence:   z.enum(["none", "monthly"]).default("none"),
  note:         z.string().trim().max(280).optional().nullable(),
});

export async function createPlannedEvent(input: z.infer<typeof createSchema>) {
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };

  const user = await requireRequestUser();
  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);

  // Cap the number of planned events so a user can't accumulate an unbounded
  // set — each monthly-recurring event also fans out to up to 24 dated
  // occurrences in the forecast window, so the ceiling protects both storage
  // and the forecast render cost.
  const PLANNED_EVENT_CAP = 100;
  const countRow = await env.DB_CORE.prepare(
    `SELECT COUNT(*) AS n FROM planned_cashflow_events
      WHERE user_id = ? OR (household_id IS NOT NULL AND household_id = ?)`,
  ).bind(user.id, householdId).first<{ n: number }>();
  if ((countRow?.n ?? 0) >= PLANNED_EVENT_CAP) {
    return { error: `You can have at most ${PLANNED_EVENT_CAP} planned events. Delete one to add another.` };
  }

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

  const user = await requireRequestUser();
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
