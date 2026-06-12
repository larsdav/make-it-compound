/**
 * POST /api/household/leave — a household MEMBER removes themselves (Gap 2).
 *
 * Owner-initiated removal is DELETE /api/household/members; the owner can't
 * leave their own household (stable code `owner_cannot_leave`) — they remove
 * members instead (dissolving a household is a support action).
 *
 * Nothing is deleted from any budget table: the member's own data stays
 * theirs, the shared (household-scoped) rows stay with the household, and
 * the member is re-gated on their own subscription from the next request
 * (removeHouseholdMember busts the gate + profile caches).
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { getUserHousehold, removeHouseholdMember } from "@/lib/household";
import { HOUSEHOLD_ERRORS } from "@/lib/errors/messages";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.household.leave" });

export async function POST(): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const household = await getUserHousehold(user.id, env);
    if (!household) return apiError(404, "You're not part of a household", { code: "no_household" });
    if (household.owner_id === user.id) {
      return apiError(400, HOUSEHOLD_ERRORS.ownerCannotLeave, { code: "owner_cannot_leave" });
    }

    await removeHouseholdMember(user.id, household.id, env, "self");

    void auditAction({
      userId:       user.id,
      action:       "household.member_left",
      resourceType: "household",
      resourceId:   household.id,
      success:      true,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("leave_failed", { userId: user.id, err });
    return serverError(HOUSEHOLD_ERRORS.leaveFailed);
  }
}
