/**
 * Coach <-> client messaging.
 *
 *   • Lives in compound-sessions (`DB_SESSIONS`).
 *   • Plaintext on purpose — see migration 0030 for rationale.
 *   • Two write paths: `sendByCoach` (scoped by coach_id) and `sendByClient`
 *     (scoped by client_id). Reads always scope by BOTH so a missing
 *     coach_id parameter can't widen the result.
 *   • 60 messages / coach-client pair / minute is the soft cap — enforced
 *     in the server-action layer, not here.
 */

import { getEnvAsync } from "@/lib/cf-context";

export const MESSAGE_MAX_LENGTH = 4_000;

export interface CoachMessage {
  id:         string;
  coachId:    string;
  clientId:   string;
  senderRole: "coach" | "client";
  body:       string;
  readAt:     string | null;
  createdAt:  string;
}

interface Row {
  id:          string;
  coach_id:    string;
  client_id:   string;
  sender_role: "coach" | "client";
  body:        string;
  read_at:     string | null;
  created_at:  string;
}

const SELECT_COLS = "id, coach_id, client_id, sender_role, body, read_at, created_at";

function mapRow(r: Row): CoachMessage {
  return {
    id:         r.id,
    coachId:    r.coach_id,
    clientId:   r.client_id,
    senderRole: r.sender_role,
    body:       r.body,
    readAt:     r.read_at,
    createdAt:  r.created_at,
  };
}

export async function listThread(
  coachId: string, clientId: string, limit = 100,
): Promise<CoachMessage[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_messages
       WHERE coach_id = ? AND client_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(coachId, clientId, limit)
    .all<Row>();
  // Oldest first for natural reading order in the UI.
  return (results ?? []).map(mapRow).reverse();
}

export async function countUnreadForCoach(coachId: string): Promise<number> {
  const env = await getEnvAsync();
  const row = await env.DB_SESSIONS
    .prepare(
      `SELECT COUNT(*) AS n FROM coach_messages
       WHERE coach_id = ? AND sender_role = 'client' AND read_at IS NULL`,
    )
    .bind(coachId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function countUnreadForClient(clientId: string): Promise<number> {
  const env = await getEnvAsync();
  const row = await env.DB_SESSIONS
    .prepare(
      `SELECT COUNT(*) AS n FROM coach_messages
       WHERE client_id = ? AND sender_role = 'coach' AND read_at IS NULL`,
    )
    .bind(clientId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

interface SendInput {
  coachId:  string;
  clientId: string;
  body:     string;
}

export async function sendByCoach(input: SendInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  return sendInternal({ ...input, senderRole: "coach" });
}
export async function sendByClient(input: SendInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  return sendInternal({ ...input, senderRole: "client" });
}

async function sendInternal(
  input: SendInput & { senderRole: "coach" | "client" },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const body = input.body.trim();
  if (!body)                                 return { ok: false, error: "Message is empty" };
  if (body.length > MESSAGE_MAX_LENGTH)      return { ok: false, error: `Message exceeds ${MESSAGE_MAX_LENGTH} chars` };

  const env = await getEnvAsync();
  const id = crypto.randomUUID();
  try {
    await env.DB_SESSIONS
      .prepare(
        `INSERT INTO coach_messages (id, coach_id, client_id, sender_role, body)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(id, input.coachId, input.clientId, input.senderRole, body)
      .run();
  } catch (err) {
    const { logger } = await import("@/lib/log");
    logger.error("coach_message_insert_failed", { module: "coach.messages", coachId: input.coachId, err });
    const { COACH_ERRORS } = await import("@/lib/errors/messages");
    return { ok: false, error: COACH_ERRORS.messageSendFailed };
  }
  return { ok: true, id };
}

/**
 * Marks all messages from the OTHER side as read.
 * `viewer` is the role of the person opening the thread; the function
 * flips read_at on messages whose `sender_role` is the opposite role.
 */
export async function markThreadRead(
  coachId: string, clientId: string, viewer: "coach" | "client",
): Promise<void> {
  const env = await getEnvAsync();
  const otherSide: "coach" | "client" = viewer === "coach" ? "client" : "coach";
  await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_messages
         SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE coach_id = ? AND client_id = ?
         AND sender_role = ? AND read_at IS NULL`,
    )
    .bind(coachId, clientId, otherSide)
    .run();
}
