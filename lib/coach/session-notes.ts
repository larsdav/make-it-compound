/**
 * Session notes — coach-private journal entries per (coach, client).
 *
 * Stored encrypted (AES-256-GCM via lib/encryption) in `compound-sessions` D1.
 * No RLS in D1 — every call here filters by `coach_id` defensively so
 * application logic alone enforces "only the owning coach can read".
 */

import { getEnvAsync } from "@/lib/cf-context";
import { encryptSessionNote, decryptSessionNote } from "@/lib/encryption";
import { generateNoteSummary } from "@/lib/ai/note-summary";
import { track } from "@/lib/analytics/track";
import { markCoachOnboardingStep } from "@/lib/coach/onboarding";
import { COACH_ERRORS } from "@/lib/errors/messages";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.session-notes" });

export interface SessionNoteRow {
  id: string;
  coach_id: string;
  client_id: string;
  note: string; // decrypted
  session_date: string;
  created_at: string;
  updated_at: string;
}

interface RawSessionNote {
  id: string;
  coach_id: string;
  client_id: string;
  note: string; // ciphertext
  session_date: string;
  created_at: string;
  updated_at: string;
}

const SELECT_COLS =
  "id, coach_id, client_id, note, session_date, created_at, updated_at";

/**
 * Read a note body, degrading gracefully on a decrypt failure. For the
 * coaching_notes domain decrypt() does NOT throw — it returns the raw
 * `enc:v<N>:…` ciphertext unchanged (wrong key after a rotation, or corrupt/
 * tampered data). Surfacing that verbatim would show the coach unreadable
 * gibberish, so substitute a clear, safe placeholder instead. The prefix test
 * mirrors isEncrypted()/PREFIX_RE in lib/encryption (kept local so this module's
 * unit tests can mock @/lib/encryption without also stubbing isEncrypted).
 */
const ENC_CIPHERTEXT_RE = /^enc:v\d+:/;
export const NOTE_DECRYPT_FAILED =
  "This note could not be decrypted. Please contact support.";

function readNoteBody(ciphertext: string): string {
  const body = decryptSessionNote(ciphertext);
  return ENC_CIPHERTEXT_RE.test(body) ? NOTE_DECRYPT_FAILED : body;
}

export async function listSessionNotes(
  coachId: string,
  clientId: string,
  opts: { startDate?: string; endDate?: string; limit?: number } = {},
): Promise<SessionNoteRow[]> {
  const env = await getEnvAsync();
  const where: string[] = ["coach_id = ?", "client_id = ?"];
  const params: unknown[] = [coachId, clientId];
  if (opts.startDate) { where.push("session_date >= ?"); params.push(opts.startDate); }
  if (opts.endDate)   { where.push("session_date <= ?"); params.push(opts.endDate); }
  const limit = Math.min(Math.max(opts.limit ?? 1000, 1), 5000);
  params.push(limit);

  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM session_notes
       WHERE ${where.join(" AND ")}
       ORDER BY session_date DESC, created_at DESC
       LIMIT ?`,
    )
    .bind(...params)
    .all<RawSessionNote>();

  return (results ?? []).map((row) => ({
    ...row,
    note: readNoteBody(row.note),
  }));
}

export async function getSessionNote(
  coachId: string,
  noteId: string,
): Promise<SessionNoteRow | null> {
  const env = await getEnvAsync();
  const row = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM session_notes
       WHERE coach_id = ? AND id = ? LIMIT 1`,
    )
    .bind(coachId, noteId)
    .first<RawSessionNote>();
  if (!row) return null;
  return { ...row, note: readNoteBody(row.note) };
}

/**
 * AI recap of one note for its owning coach. Decrypts via getSessionNote
 * (coach_id-filtered — only the owner ever reaches the plaintext), summarizes
 * in-network on Workers AI, and does NOT store the result — the route layer
 * owns caching. null = no note / AI unavailable / budget exhausted.
 */
export async function summarizeSessionNote(
  coachId: string,
  noteId: string,
): Promise<string | null> {
  const row = await getSessionNote(coachId, noteId);
  if (!row) return null;
  const env = await getEnvAsync();
  return generateNoteSummary(row.note, env);
}

export async function createSessionNote(input: {
  coachId: string;
  clientId: string;
  note: string;
  sessionDate: string; // YYYY-MM-DD
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const trimmed = input.note.trim();
  if (!trimmed) return { ok: false, error: COACH_ERRORS.noteEmpty };
  if (trimmed.length > 20_000) return { ok: false, error: COACH_ERRORS.noteTooLong };

  const env = await getEnvAsync();
  const id = crypto.randomUUID();
  try {
    await env.DB_SESSIONS
      .prepare(
        `INSERT INTO session_notes (id, coach_id, client_id, note, session_date)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(id, input.coachId, input.clientId, encryptSessionNote(trimmed), input.sessionDate)
      .run();
  } catch (err) {
    log.error("note_insert_failed", { coachId: input.coachId, err });
    return { ok: false, error: COACH_ERRORS.noteSaveFailed };
  }
  // First note completes the coach's onboarding "write your first session
  // note" step (fire-and-forget; no-op after the first).
  void markCoachOnboardingStep(input.coachId, "first_session_note");
  track(env, "coach_session_note_created", { userId: input.coachId, coachId: input.coachId });
  return { ok: true, id };
}

export async function updateSessionNote(
  coachId: string,
  noteId: string,
  patch: { note?: string; sessionDate?: string },
): Promise<{ ok: boolean; error?: string }> {
  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.note !== undefined) {
    const trimmed = patch.note.trim();
    if (!trimmed) return { ok: false, error: COACH_ERRORS.noteEmpty };
    sets.push("note = ?");
    params.push(encryptSessionNote(trimmed));
  }
  if (patch.sessionDate !== undefined) {
    sets.push("session_date = ?");
    params.push(patch.sessionDate);
  }
  if (sets.length === 0) return { ok: true };
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  const env = await getEnvAsync();
  try {
    await env.DB_SESSIONS
      .prepare(`UPDATE session_notes SET ${sets.join(", ")} WHERE coach_id = ? AND id = ?`)
      .bind(...params, coachId, noteId)
      .run();
  } catch (err) {
    log.error("note_update_failed", { coachId, noteId, err });
    return { ok: false, error: COACH_ERRORS.noteUpdateFailed };
  }
  return { ok: true };
}

export async function deleteSessionNote(
  coachId: string,
  noteId: string,
): Promise<{ ok: boolean; error?: string }> {
  const env = await getEnvAsync();
  try {
    await env.DB_SESSIONS
      .prepare("DELETE FROM session_notes WHERE coach_id = ? AND id = ?")
      .bind(coachId, noteId)
      .run();
  } catch (err) {
    log.error("note_delete_failed", { coachId, noteId, err });
    return { ok: false, error: COACH_ERRORS.noteDeleteFailed };
  }
  return { ok: true };
}

export async function countSessionNotes(coachId: string, clientId: string): Promise<number> {
  const env = await getEnvAsync();
  const row = await env.DB_SESSIONS
    .prepare(
      "SELECT COUNT(*) AS n FROM session_notes WHERE coach_id = ? AND client_id = ?",
    )
    .bind(coachId, clientId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
