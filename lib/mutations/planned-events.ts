/**
 * Shared SQL for forecast planned-cashflow events (`planned_cashflow_events`,
 * DB_CORE) — the write path behind BOTH:
 *
 *   • the web Server Actions `createPlannedEvent` / `deletePlannedEvent`
 *     (app/(app)/app/forecast/actions.ts — thin wrappers over these helpers
 *     owning only error copy, audit, and revalidatePath), and
 *   • the mobile REST mirrors POST/DELETE /api/forecast/planned-events.
 *
 * Semantics (must never drift between the two callers):
 *   - Create is capped at PLANNED_EVENT_CAP per user+household — each
 *     monthly-recurring event fans out to up to 24 dated occurrences in the
 *     forecast window, so the ceiling protects storage AND render cost.
 *   - Delete is scoped `user_id = ? OR household_id = ?` so household members
 *     can delete each other's planned events (same shared-resource pattern
 *     as goals).
 *   - Reads come from lib/forecast.getPlannedEvents (the GET /api/forecast
 *     payload) — there is no separate list helper here.
 *
 * Audit + revalidate/cache concerns stay in the callers.
 */

import { z } from "zod";
import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdKey } from "@/lib/household";

/** Max planned events per user+household (see header note). */
export const PLANNED_EVENT_CAP = 100;

// 2026-02-30 passes a regex; reject impossible dates by round-tripping.
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, "Not a real calendar date");

/** Identical to the web action's createSchema — same field names, bounds,
 *  and the impossible-date refinement. */
export const plannedEventCreateSchema = z.object({
  kind:        z.enum(["expense", "income"]),
  label:       z.string().trim().min(1).max(80),
  amountCents: z.number().int().positive().max(100_000_000), // $1M cap
  occursOn:    isoDate,
  recurrence:  z.enum(["none", "monthly"]).default("none"),
  note:        z.string().trim().max(280).optional().nullable(),
});

export type PlannedEventCreateInput = z.infer<typeof plannedEventCreateSchema>;

export type CreatePlannedEventResult =
  | { ok: true; id: string }
  | { ok: false; code: "event_cap_reached" };

/** Insert one planned event (cap-checked). Input MUST already be validated
 *  through `plannedEventCreateSchema`. */
export async function dbCreatePlannedEvent(
  userId: string,
  env:    CompoundEnv,
  input:  PlannedEventCreateInput,
): Promise<CreatePlannedEventResult> {
  const { householdId } = await getHouseholdKey(userId, env);

  const countRow = await env.DB_CORE.prepare(
    `SELECT COUNT(*) AS n FROM planned_cashflow_events
      WHERE user_id = ? OR (household_id IS NOT NULL AND household_id = ?)`,
  ).bind(userId, householdId).first<{ n: number }>();
  if ((countRow?.n ?? 0) >= PLANNED_EVENT_CAP) {
    return { ok: false, code: "event_cap_reached" };
  }

  const id = crypto.randomUUID();
  await env.DB_CORE.prepare(
    `INSERT INTO planned_cashflow_events
       (id, user_id, household_id, kind, label, amount_cents, occurs_on, recurrence, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id,
    userId,
    householdId,
    input.kind,
    input.label,
    input.amountCents,
    input.occursOn,
    input.recurrence,
    input.note ?? null,
  ).run();

  return { ok: true, id };
}

export type DeletePlannedEventResult =
  | { ok: true; event: { kind: string; label: string; amount_cents: number } | null }
  | { ok: false; code: "not_found" };

/** Delete one planned event (user- OR household-scoped). Returns the deleted
 *  row's audit metadata, or `not_found` when no row matched the scope. */
export async function dbDeletePlannedEvent(
  userId: string,
  env:    CompoundEnv,
  id:     string,
): Promise<DeletePlannedEventResult> {
  const { householdId } = await getHouseholdKey(userId, env);

  const event = await env.DB_CORE.prepare(
    `SELECT kind, label, amount_cents FROM planned_cashflow_events
      WHERE id = ?
        AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))
      LIMIT 1`,
  ).bind(id, userId, householdId)
   .first<{ kind: string; label: string; amount_cents: number }>();

  const result = await env.DB_CORE.prepare(
    `DELETE FROM planned_cashflow_events
      WHERE id = ?
        AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
  ).bind(id, userId, householdId).run();

  if ((result.meta?.changes ?? 0) === 0) {
    return { ok: false, code: "not_found" };
  }
  return { ok: true, event: event ?? null };
}
