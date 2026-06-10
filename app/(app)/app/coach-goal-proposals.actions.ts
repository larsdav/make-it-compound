"use server";

/**
 * Client-side goal proposal actions: accept (creates a real `goals` row)
 * or decline (terminal).
 *
 * Accept path threads the proposal through the same shape the existing
 * createGoal action uses, so the new goal lives in compound-core.goals
 * exactly like a self-created goal — same UI surfaces, same RLS, same
 * household scope.
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey } from "@/lib/household";
import { getById, markAcceptedByClient, declineByClient } from "@/lib/coach/goal-proposals";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach-goal-proposals.actions" });

type Result = { ok: true; goalId?: string } | { ok: false; error: string };

export async function acceptGoalProposal(input: { proposalId: string }): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  // The lib's getById ignores scope, but markAcceptedByClient scopes by
  // client_id — so we re-check ownership BEFORE writing the goals row.
  const proposal = await getById(input.proposalId);
  if (!proposal || proposal.clientId !== user.id) return { ok: false, error: "Proposal not found" };
  if (proposal.status !== "proposed")             return { ok: false, error: "Proposal already decided" };

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const goalId = crypto.randomUUID();

  // Flip the proposal first. If two requests race, only one UPDATE will
  // report changes > 0 — the loser bails out before inserting a duplicate
  // goal row. Cross-DB so we can't use a single batch.
  const claim = await markAcceptedByClient(user.id, input.proposalId, goalId);
  if (!claim.ok) return { ok: false, error: "Proposal already decided" };

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO goals (id, user_id, household_id, name, type, target_amount_cents,
                            current_amount_cents, target_date, status, emoji)
         VALUES (?, ?, ?, ?, 'savings', ?, 0, ?, 'active', ?)`,
      )
      .bind(
        goalId, user.id, householdId, proposal.title,
        proposal.targetCents, proposal.targetDate, proposal.emoji,
      )
      .run();
  } catch (err) {
    // Goal insert failed after we already claimed the proposal — leave a
    // breadcrumb so this is recoverable manually. The proposal now points
    // to a goal id that doesn't exist; on next render the UI will show the
    // proposal as accepted with a stale goal link, which is far less bad
    // than two real goals.
    log.error("goal_proposal.accept_insert_failed", { goalId, err });
    const { COACH_ERRORS } = await import("@/lib/errors/messages");
    return { ok: false, error: COACH_ERRORS.goalCreateFailed };
  }

  void auditAction({
    userId:       user.id,
    action:       "client.goal_proposal.accepted",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     { proposal_id: input.proposalId, coach_id: proposal.coachId },
  });

  revalidatePath("/app");
  revalidatePath("/app/goals");
  revalidatePath(`/coach/clients/${user.id}`);
  return { ok: true, goalId };
}

export async function declineGoalProposal(input: { proposalId: string }): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const proposal = await getById(input.proposalId);
  if (!proposal || proposal.clientId !== user.id) return { ok: false, error: "Proposal not found" };

  const res = await declineByClient(user.id, input.proposalId);
  if (!res.ok) return { ok: false, error: "Proposal already decided" };
  void auditAction({
    userId:       user.id,
    action:       "client.goal_proposal.declined",
    resourceType: "client",
    resourceId:   proposal.coachId,
    success:      true,
    metadata:     { proposal_id: input.proposalId },
  });
  revalidatePath("/app");
  return { ok: true };
}
