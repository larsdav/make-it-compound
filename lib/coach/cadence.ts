/**
 * Per-(coach, client) meeting cadence + next-session pointer.
 * Powers the daily cron that auto-generates pre-session briefs.
 */

import { getEnvAsync } from "@/lib/cf-context";

export type Cadence = "weekly" | "biweekly" | "monthly" | "quarterly" | "off";

const VALID_CADENCES: readonly Cadence[] = ["weekly", "biweekly", "monthly", "quarterly", "off"];

export function isValidCadence(c: unknown): c is Cadence {
  return typeof c === "string" && (VALID_CADENCES as readonly string[]).includes(c);
}

export interface CadenceRow {
  coachId:           string;
  clientId:          string;
  cadence:           Cadence;
  nextSessionAt:     string | null;
  lastBriefSentAt:   string | null;
}

interface Raw {
  coach_id:            string;
  client_id:           string;
  cadence:             Cadence;
  next_session_at:     string | null;
  last_brief_sent_at:  string | null;
}

function mapRow(r: Raw): CadenceRow {
  return {
    coachId:         r.coach_id,
    clientId:        r.client_id,
    cadence:         r.cadence,
    nextSessionAt:   r.next_session_at,
    lastBriefSentAt: r.last_brief_sent_at,
  };
}

export async function getCadence(coachId: string, clientId: string): Promise<CadenceRow | null> {
  const env = await getEnvAsync();
  const row = await env.DB_SESSIONS
    .prepare(
      `SELECT coach_id, client_id, cadence, next_session_at, last_brief_sent_at
       FROM coach_meeting_cadences
       WHERE coach_id = ? AND client_id = ? LIMIT 1`,
    )
    .bind(coachId, clientId)
    .first<Raw>();
  return row ? mapRow(row) : null;
}

/**
 * Set ONLY the next-session pointer for a (coach, client) pair, preserving the
 * coach's chosen `cadence`. Used by booking ingest (`/api/coach/booking-ingest`)
 * so a client-triggered booking never rewrites the coach's cadence setting.
 *
 * If no cadence row exists yet, one is created with cadence `'off'` (the coach
 * hasn't set a recurring cadence, but we still record the upcoming session so
 * the pre-session brief cron can pick it up).
 */
export type BookingSource = "coach_manual" | "calendly_embed" | "calcom_embed";

export async function setNextSessionOnly(input: {
  coachId:        string;
  clientId:       string;
  nextSessionAt:  string;
  /** Provenance stamped on `last_booking_source` (migration 0113). */
  bookingSource?: BookingSource;
}): Promise<{ ok: boolean; error?: string }> {
  const t = Date.parse(input.nextSessionAt);
  if (Number.isNaN(t)) return { ok: false, error: "next_session_at must be ISO-8601" };
  const env = await getEnvAsync();
  // On conflict, touch ONLY next_session_at (+ provenance) — leave `cadence`
  // untouched. On first insert, default cadence to 'off' (no recurring
  // schedule set yet).
  await env.DB_SESSIONS
    .prepare(
      `INSERT INTO coach_meeting_cadences
         (id, coach_id, client_id, cadence, next_session_at, last_booking_source)
       VALUES (?, ?, ?, 'off', ?, ?)
       ON CONFLICT(coach_id, client_id) DO UPDATE SET
         next_session_at     = excluded.next_session_at,
         last_booking_source = excluded.last_booking_source,
         updated_at          = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      crypto.randomUUID(),
      input.coachId,
      input.clientId,
      input.nextSessionAt,
      input.bookingSource ?? null,
    )
    .run();
  return { ok: true };
}

export async function upsertCadence(input: {
  coachId:       string;
  clientId:      string;
  cadence:       Cadence;
  nextSessionAt: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isValidCadence(input.cadence)) return { ok: false, error: "Invalid cadence" };
  // Validate ISO timestamp if provided.
  if (input.nextSessionAt) {
    const t = Date.parse(input.nextSessionAt);
    if (Number.isNaN(t)) return { ok: false, error: "next_session_at must be ISO-8601" };
  }
  const env = await getEnvAsync();
  // Single statement upsert — SQLite ON CONFLICT closes the SELECT/INSERT
  // race that the previous two-statement implementation had open. Relies
  // on the unique constraint on (coach_id, client_id) from migration 0032.
  await env.DB_SESSIONS
    .prepare(
      `INSERT INTO coach_meeting_cadences (id, coach_id, client_id, cadence, next_session_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(coach_id, client_id) DO UPDATE SET
         cadence         = excluded.cadence,
         next_session_at = excluded.next_session_at,
         updated_at      = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), input.coachId, input.clientId, input.cadence, input.nextSessionAt)
    .run();
  return { ok: true };
}
