/**
 * DELETE /api/coach/clients/[clientId]/goal-proposals/[proposalId] —
 * withdraw a still-open proposal (mobile mirror of withdrawGoalProposal).
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import { withdrawByCoach } from "@/lib/coach/goal-proposals";
import { auditAction } from "@/lib/audit";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.goal-proposals.item" });

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string; proposalId: string }> },
) {
  const { clientId, proposalId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const res = await withdrawByCoach(user.id, proposalId);
    if (!res.ok) return badRequest("Proposal already decided.");
    void auditAction({
      userId:       user.id,
      action:       "coach.goal_proposal.withdrawn",
      resourceType: "client",
      resourceId:   clientId,
      success:      true,
      metadata:     { proposal_id: proposalId },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("withdraw_failed", { coachId: user.id, proposalId, err });
    return serverError();
  }
}
