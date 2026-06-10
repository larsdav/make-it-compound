/**
 * Coach goal proposals — coach drafts a goal, client one-clicks accept
 * which creates a real `goals` row in compound-core (RLS unchanged).
 *
 * Lives in compound-sessions. Status transitions are linear:
 *   proposed → accepted (terminal, with goal id)
 *   proposed → declined (terminal)
 *   proposed → withdrawn (coach pulled it back)
 */

import { getEnvAsync } from "@/lib/cf-context";

export type ProposalStatus = "proposed" | "accepted" | "declined" | "withdrawn";

export const PROPOSAL_MAX_TITLE = 100;
export const PROPOSAL_MAX_RATIONALE = 1_000;

export interface GoalProposal {
  id:              string;
  coachId:         string;
  clientId:        string;
  title:           string;
  rationale:       string | null;
  targetCents:     number;
  targetDate:      string | null;
  emoji:           string | null;
  status:          ProposalStatus;
  acceptedGoalId:  string | null;
  decidedAt:       string | null;
  createdAt:       string;
}

interface Row {
  id:                string;
  coach_id:          string;
  client_id:         string;
  title:             string;
  rationale:         string | null;
  target_cents:      number;
  target_date:       string | null;
  emoji:             string | null;
  status:            ProposalStatus;
  accepted_goal_id:  string | null;
  decided_at:        string | null;
  created_at:        string;
}

const SELECT_COLS =
  "id, coach_id, client_id, title, rationale, target_cents, target_date, emoji, status, accepted_goal_id, decided_at, created_at";

function mapRow(r: Row): GoalProposal {
  return {
    id:             r.id,
    coachId:        r.coach_id,
    clientId:       r.client_id,
    title:          r.title,
    rationale:      r.rationale,
    targetCents:    r.target_cents,
    targetDate:     r.target_date,
    emoji:          r.emoji,
    status:         r.status,
    acceptedGoalId: r.accepted_goal_id,
    decidedAt:      r.decided_at,
    createdAt:      r.created_at,
  };
}

// ── Reads ──────────────────────────────────────────────────────────────────

export async function listForCoach(coachId: string, clientId: string): Promise<GoalProposal[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_goal_proposals
       WHERE coach_id = ? AND client_id = ?
       ORDER BY created_at DESC LIMIT 50`,
    )
    .bind(coachId, clientId)
    .all<Row>();
  return (results ?? []).map(mapRow);
}

/** Client view — only proposed-status items the client can act on. */
export async function listOpenForClient(clientId: string): Promise<GoalProposal[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      `SELECT ${SELECT_COLS} FROM coach_goal_proposals
       WHERE client_id = ? AND status = 'proposed'
       ORDER BY created_at DESC`,
    )
    .bind(clientId)
    .all<Row>();
  return (results ?? []).map(mapRow);
}

export async function getById(id: string): Promise<GoalProposal | null> {
  const env = await getEnvAsync();
  const row = await env.DB_SESSIONS
    .prepare(`SELECT ${SELECT_COLS} FROM coach_goal_proposals WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<Row>();
  return row ? mapRow(row) : null;
}

// ── Writes ─────────────────────────────────────────────────────────────────

export interface CreateInput {
  coachId:     string;
  clientId:    string;
  title:       string;
  rationale?:  string | null;
  targetCents: number;
  targetDate?: string | null;
  emoji?:      string | null;
}

export async function create(input: CreateInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const title = input.title.trim();
  if (!title)                                  return { ok: false, error: "Title is required" };
  if (title.length > PROPOSAL_MAX_TITLE)       return { ok: false, error: "Title too long" };
  if (!Number.isFinite(input.targetCents) || input.targetCents <= 0) {
    return { ok: false, error: "Target amount must be greater than $0" };
  }
  if (input.targetCents > 999_999_999_00)      return { ok: false, error: "Target too large" };
  const rationale = (input.rationale ?? "").trim() || null;
  if (rationale && rationale.length > PROPOSAL_MAX_RATIONALE) {
    return { ok: false, error: "Rationale too long" };
  }
  const targetDate = input.targetDate?.trim() || null;
  if (targetDate && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    return { ok: false, error: "Target date must be YYYY-MM-DD" };
  }

  const env = await getEnvAsync();
  const id = crypto.randomUUID();
  try {
    await env.DB_SESSIONS
      .prepare(
        `INSERT INTO coach_goal_proposals
           (id, coach_id, client_id, title, rationale, target_cents, target_date, emoji)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, input.coachId, input.clientId, title, rationale, input.targetCents, targetDate, input.emoji ?? null)
      .run();
  } catch (err) {
    const { logger } = await import("@/lib/log");
    logger.error("goal_proposal_insert_failed", { module: "coach.goal-proposals", coachId: input.coachId, err });
    const { COACH_ERRORS } = await import("@/lib/errors/messages");
    return { ok: false, error: COACH_ERRORS.proposalSaveFailed };
  }
  return { ok: true, id };
}

export async function withdrawByCoach(coachId: string, id: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const res = await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_goal_proposals
         SET status = 'withdrawn', decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE coach_id = ? AND id = ? AND status = 'proposed'`,
    )
    .bind(coachId, id)
    .run();
  return { ok: (res.meta?.changes ?? 0) > 0 };
}

/**
 * Mark accepted + record the goal_id the client created.
 *
 * Returns ok=false when the proposal wasn't in 'proposed' status (raced or
 * already decided) so the caller can roll back the side-effect of inserting
 * a goal row. The WHERE clause makes the transition atomic at the DB layer.
 */
export async function markAcceptedByClient(
  clientId: string, id: string, goalId: string,
): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const res = await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_goal_proposals
         SET status = 'accepted', accepted_goal_id = ?,
             decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE client_id = ? AND id = ? AND status = 'proposed'`,
    )
    .bind(goalId, clientId, id)
    .run();
  return { ok: (res.meta?.changes ?? 0) > 0 };
}

export async function declineByClient(clientId: string, id: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  const res = await env.DB_SESSIONS
    .prepare(
      `UPDATE coach_goal_proposals
         SET status = 'declined', decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE client_id = ? AND id = ? AND status = 'proposed'`,
    )
    .bind(clientId, id)
    .run();
  return { ok: (res.meta?.changes ?? 0) > 0 };
}
