/**
 * Coach discussion points — session-prep 🔖 flags on a client's budget
 * categories / transactions (migration 0115, compound-sessions).
 *
 *   • COACH-private workflow data (like session notes): the coach is the
 *     sole writer AND the sole reader; the client never sees these.
 *   • `label`/`detail` are display snapshots taken at flag time so readers
 *     never join into the client's ledger/category tables.
 *   • Flags are ephemeral prep notes: add is an idempotent upsert (re-flag
 *     refreshes the snapshot), remove is a hard DELETE, and "clear all"
 *     resets after a session.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";
import type { DiscussionPointResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "coach.discussion-points" });

export type DiscussionItemType = "category" | "transaction";

export const DISCUSSION_LABEL_MAX  = 140;
export const DISCUSSION_DETAIL_MAX = 200;
/** Abuse backstop — far above any real session-prep list. */
export const DISCUSSION_POINTS_CAP = 200;

interface Row {
  id:         string;
  item_type:  DiscussionItemType;
  item_id:    string;
  label:      string;
  detail:     string | null;
  created_at: string;
}

const SELECT_COLS = "id, item_type, item_id, label, detail, created_at";

function mapRow(r: Row): DiscussionPointResponse {
  return {
    id:        r.id,
    itemType:  r.item_type,
    itemId:    r.item_id,
    label:     r.label,
    detail:    r.detail,
    createdAt: r.created_at,
  };
}

/** All flags for one client, newest first. */
export async function listForCoach(
  coachId: string,
  clientId: string,
): Promise<DiscussionPointResponse[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_discussion_points
       WHERE coach_id = ? AND client_id = ?
       ORDER BY created_at DESC`,
    )
    .bind(coachId, clientId)
    .all<Row>();
  return (results ?? []).map(mapRow);
}

export interface AddInput {
  coachId:  string;
  clientId: string;
  itemType: DiscussionItemType;
  itemId:   string;
  label:    string;
  detail?:  string | null;
}

/** Flag an item (idempotent — re-flagging refreshes the label snapshot). */
export async function add(
  input: AddInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const label = input.label.trim().slice(0, DISCUSSION_LABEL_MAX);
  if (!label) return { ok: false, error: "Label is required" };
  const detail = (input.detail ?? "").trim().slice(0, DISCUSSION_DETAIL_MAX) || null;

  const env = await getEnvAsync();
  try {
    const count = await env.DB_SESSIONS
      .prepare(
        `SELECT COUNT(*) AS n FROM coach_discussion_points
         WHERE coach_id = ? AND client_id = ?`,
      )
      .bind(input.coachId, input.clientId)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= DISCUSSION_POINTS_CAP) {
      return { ok: false, error: "Discussion list is full — clear some points first" };
    }

    await env.DB_SESSIONS
      .prepare(
        `INSERT INTO coach_discussion_points
           (id, coach_id, client_id, item_type, item_id, label, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (coach_id, client_id, item_type, item_id)
         DO UPDATE SET label = excluded.label, detail = excluded.detail`,
      )
      .bind(
        crypto.randomUUID(),
        input.coachId,
        input.clientId,
        input.itemType,
        input.itemId,
        label,
        detail,
      )
      .run();
  } catch (err) {
    log.error("discussion_point_add_failed", { coachId: input.coachId, err });
    return { ok: false, error: "Could not save the discussion point" };
  }
  return { ok: true };
}

/** Un-flag one item (idempotent — deleting an absent flag is a no-op). */
export async function remove(
  coachId: string,
  clientId: string,
  itemType: DiscussionItemType,
  itemId: string,
): Promise<{ ok: true }> {
  const env = await getEnvAsync();
  await env.DB_SESSIONS
    .prepare(
      `DELETE FROM coach_discussion_points
       WHERE coach_id = ? AND client_id = ? AND item_type = ? AND item_id = ?`,
    )
    .bind(coachId, clientId, itemType, itemId)
    .run();
  return { ok: true };
}

/** Post-session reset — clears the whole list for one client. */
export async function clearAll(coachId: string, clientId: string): Promise<{ ok: true }> {
  const env = await getEnvAsync();
  await env.DB_SESSIONS
    .prepare(
      `DELETE FROM coach_discussion_points WHERE coach_id = ? AND client_id = ?`,
    )
    .bind(coachId, clientId)
    .run();
  return { ok: true };
}
