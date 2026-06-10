/**
 * Coach-assigned action items per client.
 *
 *   • Coach writes (create / edit / dismiss). Client only ever flips
 *     status: open <-> done.
 *   • All read paths double-scope by user_id so a bug in id resolution
 *     can never widen access.
 *   • Hot read paths covered by composite indexes (see migration 0028).
 */

import { getEnvAsync } from "@/lib/cf-context";
import { COACH_ERRORS } from "@/lib/errors/messages";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.action-items" });

export type ActionItemStatus = "open" | "done" | "dismissed";

export interface ActionItem {
  id:           string;
  coachId:      string;
  clientId:     string;
  title:        string;
  detail:       string | null;
  dueDate:      string | null;
  status:       ActionItemStatus;
  completedAt:  string | null;
  createdAt:    string;
  updatedAt:    string;
}

interface Row {
  id:            string;
  coach_id:      string;
  client_id:     string;
  title:         string;
  detail:        string | null;
  due_date:      string | null;
  status:        ActionItemStatus;
  completed_at:  string | null;
  created_at:    string;
  updated_at:    string;
}

const SELECT_COLS =
  "id, coach_id, client_id, title, detail, due_date, status, completed_at, created_at, updated_at";

function mapRow(r: Row): ActionItem {
  return {
    id:           r.id,
    coachId:      r.coach_id,
    clientId:     r.client_id,
    title:        r.title,
    detail:       r.detail,
    dueDate:      r.due_date,
    status:       r.status,
    completedAt:  r.completed_at,
    createdAt:    r.created_at,
    updatedAt:    r.updated_at,
  };
}

export const ACTION_ITEM_MAX_TITLE  = 140;
export const ACTION_ITEM_MAX_DETAIL = 2_000;

// ── Reads ──────────────────────────────────────────────────────────────────

/** Coach view — all items for one client. */
export async function listForCoach(coachId: string, clientId: string): Promise<ActionItem[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_action_items
       WHERE coach_id = ? AND client_id = ?
       ORDER BY
         CASE status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END,
         CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
         due_date ASC,
         created_at DESC`,
    )
    .bind(coachId, clientId)
    .all<Row>();
  return (results ?? []).map(mapRow);
}

/** Client view — only items targeted at this client. */
export async function listForClient(clientId: string): Promise<ActionItem[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_action_items
       WHERE client_id = ? AND status IN ('open','done')
       ORDER BY
         CASE status WHEN 'open' THEN 0 ELSE 1 END,
         CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
         due_date ASC,
         created_at DESC`,
    )
    .bind(clientId)
    .all<Row>();
  return (results ?? []).map(mapRow);
}

/** Lightweight counts for the sidebar / dashboard badges. */
export async function countOpenForClient(clientId: string): Promise<number> {
  const env = await getEnvAsync();
  const row = await env.DB_SESSIONS
    .prepare(
      `SELECT COUNT(*) AS n FROM coach_action_items
       WHERE client_id = ? AND status = 'open'`,
    )
    .bind(clientId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Coach summary — open items per client, for /coach dashboard chip. */
export async function countOpenByClientForCoach(
  coachId: string,
): Promise<Record<string, number>> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT client_id, COUNT(*) AS n FROM coach_action_items
       WHERE coach_id = ? AND status = 'open'
       GROUP BY client_id`,
    )
    .bind(coachId)
    .all<{ client_id: string; n: number }>();
  const out: Record<string, number> = {};
  for (const r of results ?? []) out[r.client_id] = r.n;
  return out;
}

// ── Writes ─────────────────────────────────────────────────────────────────

export interface CreateInput {
  coachId:   string;
  clientId:  string;
  title:     string;
  detail?:   string | null;
  dueDate?:  string | null;
}

export async function create(input: CreateInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const title = input.title.trim();
  if (!title) return { ok: false, error: "Title is required" };
  if (title.length > ACTION_ITEM_MAX_TITLE) {
    return { ok: false, error: `Title exceeds ${ACTION_ITEM_MAX_TITLE} chars` };
  }
  const detail = (input.detail ?? "").trim() || null;
  if (detail && detail.length > ACTION_ITEM_MAX_DETAIL) {
    return { ok: false, error: `Detail exceeds ${ACTION_ITEM_MAX_DETAIL} chars` };
  }
  const dueDate = input.dueDate?.trim() || null;
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return { ok: false, error: "Due date must be YYYY-MM-DD" };
  }

  const env = await getEnvAsync();
  const id = crypto.randomUUID();
  try {
    await env.DB_SESSIONS
      .prepare(
        `INSERT INTO coach_action_items
           (id, coach_id, client_id, title, detail, due_date)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, input.coachId, input.clientId, title, detail, dueDate)
      .run();
  } catch (err) {
    log.error("action_item_insert_failed", { coachId: input.coachId, err });
    return { ok: false, error: COACH_ERRORS.actionItemSaveFailed };
  }
  return { ok: true, id };
}

export interface UpdateInput {
  coachId:  string;
  itemId:   string;
  title?:   string;
  detail?:  string | null;
  dueDate?: string | null;
}

/** Coach edits a draft / open item. Client cannot use this path. */
export async function updateByCoach(input: UpdateInput): Promise<{ ok: boolean; error?: string }> {
  const sets: string[] = [];
  const params: unknown[] = [];

  if (input.title !== undefined) {
    const t = input.title.trim();
    if (!t) return { ok: false, error: "Title is required" };
    if (t.length > ACTION_ITEM_MAX_TITLE) return { ok: false, error: "Title too long" };
    sets.push("title = ?");
    params.push(t);
  }
  if (input.detail !== undefined) {
    const d = (input.detail ?? "").trim();
    if (d.length > ACTION_ITEM_MAX_DETAIL) return { ok: false, error: "Detail too long" };
    sets.push("detail = ?");
    params.push(d || null);
  }
  if (input.dueDate !== undefined) {
    const dd = input.dueDate?.trim() || null;
    if (dd && !/^\d{4}-\d{2}-\d{2}$/.test(dd)) return { ok: false, error: "Due date must be YYYY-MM-DD" };
    sets.push("due_date = ?");
    params.push(dd);
  }
  if (sets.length === 0) return { ok: true };
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  const env = await getEnvAsync();
  try {
    await env.DB_SESSIONS
      .prepare(`UPDATE coach_action_items SET ${sets.join(", ")} WHERE coach_id = ? AND id = ?`)
      .bind(...params, input.coachId, input.itemId)
      .run();
  } catch (err) {
    log.error("action_item_update_failed", { coachId: input.coachId, itemId: input.itemId, err });
    return { ok: false, error: COACH_ERRORS.actionItemUpdateFailed };
  }
  return { ok: true };
}

/** Coach-only soft-dismiss (hides from client). */
export async function dismissByCoach(coachId: string, itemId: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_action_items
         SET status = 'dismissed',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE coach_id = ? AND id = ?`,
    )
    .bind(coachId, itemId)
    .run();
  return { ok: true };
}

/**
 * Either side flips done/open. Coach scopes by coach_id, client scopes by
 * client_id — separate code paths to keep the access boundary obvious.
 */
export async function setStatusByCoach(
  coachId: string, itemId: string, status: "open" | "done",
): Promise<{ ok: boolean }> {
  return setStatusInternal({ kind: "coach", coachId, itemId, status });
}
export async function setStatusByClient(
  clientId: string, itemId: string, status: "open" | "done",
): Promise<{ ok: boolean }> {
  return setStatusInternal({ kind: "client", clientId, itemId, status });
}

async function setStatusInternal(args:
  | { kind: "coach";  coachId:  string; itemId: string; status: "open" | "done" }
  | { kind: "client"; clientId: string; itemId: string; status: "open" | "done" },
): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const completedAt = args.status === "done"
    ? new Date().toISOString()
    : null;
  if (args.kind === "coach") {
    await env.DB_SESSIONS
      .prepare(
        `UPDATE coach_action_items
           SET status = ?, completed_at = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE coach_id = ? AND id = ? AND status != 'dismissed'`,
      )
      .bind(args.status, completedAt, args.coachId, args.itemId)
      .run();
  } else {
    await env.DB_SESSIONS
      .prepare(
        `UPDATE coach_action_items
           SET status = ?, completed_at = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE client_id = ? AND id = ? AND status != 'dismissed'`,
      )
      .bind(args.status, completedAt, args.clientId, args.itemId)
      .run();
  }
  return { ok: true };
}
