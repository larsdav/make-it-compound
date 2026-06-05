/**
 * Shared SQL helpers for pay-schedule mutations (Spec 3, Tier A).
 *
 * Accepts any D1Queryable. Validation stays in the caller. The pay schedule is
 * per-user (UNIQUE user_id), so these are simple owner-scoped operations — no
 * household merge.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { PayFrequency } from "@/lib/budget/pay-periods";

export interface PayScheduleRow {
  frequency: PayFrequency;
  anchorDate: string;
  amountCents: number | null;
}

/** Read the caller's pay schedule, or null when none is set. */
export async function dbGetPaySchedule(
  db: D1Queryable,
  userId: string,
): Promise<PayScheduleRow | null> {
  const row = await db
    .prepare(
      `SELECT frequency, anchor_date AS anchorDate, amount_cents AS amountCents
         FROM pay_schedules WHERE user_id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ frequency: PayFrequency; anchorDate: string; amountCents: number | null }>();
  return row ?? null;
}

/** Upsert the caller's single pay schedule (one row per user). */
export async function dbUpsertPaySchedule(
  db: D1Queryable,
  userId: string,
  data: PayScheduleRow,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO pay_schedules (id, user_id, frequency, anchor_date, amount_cents)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         frequency    = excluded.frequency,
         anchor_date  = excluded.anchor_date,
         amount_cents = excluded.amount_cents,
         updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), userId, data.frequency, data.anchorDate, data.amountCents)
    .run();
}

/** Delete the caller's pay schedule. Returns rows changed (0 or 1). */
export async function dbDeletePaySchedule(db: D1Queryable, userId: string): Promise<number> {
  const res = await db
    .prepare(`DELETE FROM pay_schedules WHERE user_id = ?`)
    .bind(userId)
    .run();
  return res.meta?.changes ?? 0;
}
