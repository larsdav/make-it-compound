/**
 * Coach homework assignments per client (migration 0102).
 *
 * Between-session homework with CONTENT: a markdown body (the lesson /
 * instructions) plus a client-writable response note. Access model mirrors
 * lib/coach/action-items.ts:
 *   • Coach writes title/body/due/status/dismiss. Client only flips
 *     status open<->done and writes `client_note`.
 *   • All read paths double-scope by id so a bug in id resolution can
 *     never widen access.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.assignments" });

export type AssignmentStatus = "open" | "done" | "dismissed";

export interface Assignment {
  id:          string;
  coachId:     string;
  clientId:    string;
  title:       string;
  body:        string | null;
  dueDate:     string | null;
  status:      AssignmentStatus;
  clientNote:  string | null;
  completedAt: string | null;
  createdAt:   string;
  updatedAt:   string;
}

interface Row {
  id:           string;
  coach_id:     string;
  client_id:    string;
  title:        string;
  body:         string | null;
  due_date:     string | null;
  status:       AssignmentStatus;
  client_note:  string | null;
  completed_at: string | null;
  created_at:   string;
  updated_at:   string;
}

const SELECT_COLS =
  "id, coach_id, client_id, title, body, due_date, status, client_note, completed_at, created_at, updated_at";

function mapRow(r: Row): Assignment {
  return {
    id:          r.id,
    coachId:     r.coach_id,
    clientId:    r.client_id,
    title:       r.title,
    body:        r.body,
    dueDate:     r.due_date,
    status:      r.status,
    clientNote:  r.client_note,
    completedAt: r.completed_at,
    createdAt:   r.created_at,
    updatedAt:   r.updated_at,
  };
}

export const ASSIGNMENT_MAX_TITLE = 140;
export const ASSIGNMENT_MAX_BODY  = 20_000;
export const ASSIGNMENT_MAX_NOTE  = 2_000;

const ORDER =
  `ORDER BY
     CASE status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END,
     CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
     due_date ASC,
     created_at DESC`;

// ── Reads ──────────────────────────────────────────────────────────────────

export async function listAssignmentsForCoach(coachId: string, clientId: string): Promise<Assignment[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_assignments
       WHERE coach_id = ? AND client_id = ? ${ORDER}`,
    )
    .bind(coachId, clientId)
    .all<Row>();
  return (results ?? []).map(mapRow);
}

/** Client view — dismissed rows are hidden. */
export async function listAssignmentsForClient(clientId: string): Promise<Assignment[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_assignments
       WHERE client_id = ? AND status IN ('open','done') ${ORDER}`,
    )
    .bind(clientId)
    .all<Row>();
  return (results ?? []).map(mapRow);
}

// ── Validation ─────────────────────────────────────────────────────────────

function validateFields(input: { title?: string; body?: string | null; dueDate?: string | null }):
  | { ok: true; title?: string; body?: string | null; dueDate?: string | null }
  | { ok: false; error: string } {
  let title: string | undefined;
  if (input.title !== undefined) {
    title = input.title.trim();
    if (!title) return { ok: false, error: "Title is required" };
    if (title.length > ASSIGNMENT_MAX_TITLE) return { ok: false, error: `Title exceeds ${ASSIGNMENT_MAX_TITLE} chars` };
  }
  let body: string | null | undefined;
  if (input.body !== undefined) {
    body = (input.body ?? "").trim() || null;
    if (body && body.length > ASSIGNMENT_MAX_BODY) return { ok: false, error: `Body exceeds ${ASSIGNMENT_MAX_BODY} chars` };
  }
  let dueDate: string | null | undefined;
  if (input.dueDate !== undefined) {
    dueDate = input.dueDate?.trim() || null;
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return { ok: false, error: "Due date must be YYYY-MM-DD" };
  }
  return { ok: true, title, body, dueDate };
}

// ── Writes ─────────────────────────────────────────────────────────────────

export async function createAssignment(input: {
  coachId:  string;
  clientId: string;
  title:    string;
  body?:    string | null;
  dueDate?: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const v = validateFields({ title: input.title, body: input.body ?? null, dueDate: input.dueDate ?? null });
  if (!v.ok) return v;

  const env = await getEnvAsync();
  const id = crypto.randomUUID();
  try {
    await env.DB_SESSIONS
      .prepare(
        `INSERT INTO coach_assignments (id, coach_id, client_id, title, body, due_date)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, input.coachId, input.clientId, v.title, v.body ?? null, v.dueDate ?? null)
      .run();
  } catch (err) {
    log.error("assignment_insert_failed", { coachId: input.coachId, err });
    return { ok: false, error: "The assignment couldn't be saved. Check your connection and try again." };
  }
  return { ok: true, id };
}

export async function updateAssignmentByCoach(input: {
  coachId:      string;
  assignmentId: string;
  title?:       string;
  body?:        string | null;
  dueDate?:     string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const v = validateFields(input);
  if (!v.ok) return v;

  const sets: string[] = [];
  const params: unknown[] = [];
  if (v.title !== undefined)   { sets.push("title = ?");    params.push(v.title); }
  if (v.body !== undefined)    { sets.push("body = ?");     params.push(v.body); }
  if (v.dueDate !== undefined) { sets.push("due_date = ?"); params.push(v.dueDate); }
  if (sets.length === 0) return { ok: true };
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  const env = await getEnvAsync();
  try {
    await env.DB_SESSIONS
      .prepare(`UPDATE coach_assignments SET ${sets.join(", ")} WHERE coach_id = ? AND id = ?`)
      .bind(...params, input.coachId, input.assignmentId)
      .run();
  } catch (err) {
    log.error("assignment_update_failed", { coachId: input.coachId, assignmentId: input.assignmentId, err });
    return { ok: false, error: "The change couldn't be saved. Try again." };
  }
  return { ok: true };
}

/** Coach-only soft-dismiss (hides from client). Never hard-delete. */
export async function dismissAssignmentByCoach(coachId: string, assignmentId: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_assignments
         SET status = 'dismissed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE coach_id = ? AND id = ?`,
    )
    .bind(coachId, assignmentId)
    .run();
  return { ok: true };
}

/** Client flips done/open. Scoped by client_id only. */
export async function setAssignmentStatusByClient(
  clientId: string,
  assignmentId: string,
  status: "open" | "done",
): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_assignments
         SET status = ?, completed_at = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE client_id = ? AND id = ? AND status != 'dismissed'`,
    )
    .bind(status, status === "done" ? new Date().toISOString() : null, clientId, assignmentId)
    .run();
  return { ok: true };
}

/** Client writes their response note. */
export async function setAssignmentNoteByClient(
  clientId: string,
  assignmentId: string,
  note: string,
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = note.trim();
  if (trimmed.length > ASSIGNMENT_MAX_NOTE) {
    return { ok: false, error: `Note exceeds ${ASSIGNMENT_MAX_NOTE} chars` };
  }
  const env = await getEnvAsync();
  await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_assignments
         SET client_note = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE client_id = ? AND id = ? AND status != 'dismissed'`,
    )
    .bind(trimmed || null, clientId, assignmentId)
    .run();
  return { ok: true };
}
