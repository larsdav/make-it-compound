/**
 * Session notes — coach-private journal entries per (coach, client).
 *
 * Stored encrypted via lib/encryption (AES-256-GCM, same key schedule as
 * legacy coaching_notes). NEVER readable by the client — the RLS policy
 * grants SELECT only to the owning coach and admin.
 *
 * Every call here goes through the service-role admin client; we still
 * pass `coach_id` filters defensively so a future code path that forgets
 * to lock the query down can't accidentally widen access.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { encryptSessionNote, decryptSessionNote } from "@/lib/encryption";

export interface SessionNoteRow {
  id:           string;
  coach_id:     string;
  client_id:    string;
  note:         string;        // decrypted
  session_date: string;
  created_at:   string;
  updated_at:   string;
}

export async function listSessionNotes(
  coachId: string,
  clientId: string,
): Promise<SessionNoteRow[]> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("session_notes")
    .select("id, coach_id, client_id, note, session_date, created_at, updated_at")
    .eq("coach_id", coachId)
    .eq("client_id", clientId)
    .order("session_date", { ascending: false })
    .order("created_at", { ascending: false });

  return (data ?? []).map((row) => ({
    ...row,
    note: decryptSessionNote(row.note),
  })) as SessionNoteRow[];
}

export async function getSessionNote(
  coachId: string,
  noteId: string,
): Promise<SessionNoteRow | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("session_notes")
    .select("id, coach_id, client_id, note, session_date, created_at, updated_at")
    .eq("coach_id", coachId)
    .eq("id", noteId)
    .maybeSingle();
  if (!data) return null;
  return { ...data, note: decryptSessionNote(data.note) } as SessionNoteRow;
}

export async function createSessionNote(input: {
  coachId:     string;
  clientId:    string;
  note:        string;
  sessionDate: string;        // YYYY-MM-DD
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const admin = createAdminClient();
  const trimmed = input.note.trim();
  if (!trimmed) return { ok: false, error: "Note is empty" };
  if (trimmed.length > 20_000) return { ok: false, error: "Note exceeds 20,000 chars" };

  const { data, error } = await admin
    .from("session_notes")
    .insert({
      coach_id:     input.coachId,
      client_id:    input.clientId,
      note:         encryptSessionNote(trimmed),
      session_date: input.sessionDate,
    })
    .select("id")
    .single();

  if (error || !data) return { ok: false, error: error?.message ?? "insert_failed" };
  return { ok: true, id: data.id };
}

export async function updateSessionNote(
  coachId: string,
  noteId: string,
  patch: { note?: string; sessionDate?: string },
): Promise<{ ok: boolean; error?: string }> {
  const admin = createAdminClient();
  const updates: { note?: string; session_date?: string } = {};
  if (patch.note !== undefined) {
    const trimmed = patch.note.trim();
    if (!trimmed) return { ok: false, error: "Note is empty" };
    updates.note = encryptSessionNote(trimmed);
  }
  if (patch.sessionDate !== undefined) updates.session_date = patch.sessionDate;
  if (Object.keys(updates).length === 0) return { ok: true };

  const { error } = await admin
    .from("session_notes")
    .update(updates)
    .eq("coach_id", coachId)
    .eq("id", noteId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function deleteSessionNote(
  coachId: string,
  noteId: string,
): Promise<{ ok: boolean; error?: string }> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("session_notes")
    .delete()
    .eq("coach_id", coachId)
    .eq("id", noteId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function countSessionNotes(coachId: string, clientId: string): Promise<number> {
  const admin = createAdminClient();
  const { count } = await admin
    .from("session_notes")
    .select("id", { count: "exact", head: true })
    .eq("coach_id", coachId)
    .eq("client_id", clientId);
  return count ?? 0;
}
