/**
 * POST /api/goal-proposals/[id] — the client decides a proposal.
 * Body: { decision: "accept" | "decline" }.
 *
 * Mobile mirror of acceptGoalProposal / declineGoalProposal — accept claims
 * the proposal first (race-safe UPDATE) and then inserts the real goals row,
 * identical to the web action. Stable error code: already_decided.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey } from "@/lib/household";
import { getById, markAcceptedByClient, declineByClient } from "@/lib/coach/goal-proposals";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, apiError } from "@/lib/api-error";
import { COACH_ERRORS } from "@/lib/errors/messages";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.goal-proposals.decide" });

const bodySchema = z.object({ decision: z.enum(["accept", "decline"]) });

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  // getById ignores scope, so re-check ownership BEFORE any write — same
  // guard as the web action.
  const proposal = await getById(id);
  if (!proposal || proposal.clientId !== user.id) return notFound();
  if (proposal.status !== "proposed") {
    return apiError(409, "This proposal has already been decided.", { code: "already_decided" });
  }

  if (parsed.data.decision === "decline") {
    const res = await declineByClient(user.id, id);
    if (!res.ok) {
      return apiError(409, "This proposal has already been decided.", { code: "already_decided" });
    }
    void auditAction({
      userId:       user.id,
      action:       "client.goal_proposal.declined",
      resourceType: "client",
      resourceId:   proposal.coachId,
      success:      true,
      metadata:     { proposal_id: id },
    });
    return NextResponse.json({ ok: true });
  }

  // Accept: claim first (only one racer wins), then insert the goals row.
  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const goalId = crypto.randomUUID();

  const claim = await markAcceptedByClient(user.id, id, goalId);
  if (!claim.ok) {
    return apiError(409, "This proposal has already been decided.", { code: "already_decided" });
  }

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
    // Same recovery posture as the web action: claimed-but-no-goal is
    // recoverable manually and far less bad than a duplicate goal.
    log.error("goal_proposal.accept_insert_failed", { goalId, err });
    return apiError(500, COACH_ERRORS.goalCreateFailed);
  }

  void auditAction({
    userId:       user.id,
    action:       "client.goal_proposal.accepted",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     { proposal_id: id, coach_id: proposal.coachId },
  });

  return NextResponse.json({ ok: true, goalId });
}
