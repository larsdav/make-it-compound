/**
 * POST /api/account/cancel-deletion
 *
 * Reverts a scheduled deletion if the user is still within the 7-day grace
 * window. Returns 409 if there is nothing scheduled or the deadline has
 * already passed.
 *
 * No request body — the action is implicit in being signed-in to a
 * scheduled-deletion account.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { writeAuditLog } from "@/lib/audit";
import { cancelDeletion } from "@/lib/lifecycle/deletion";
import { apiError, unauthorized, serverError } from "@/lib/api-error";

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const result = await cancelDeletion(user.id);

    if (!result.ok) {
      await writeAuditLog(req, {
        userId:       user.id,
        action:       "account_deletion.canceled",
        resourceType: "user",
        resourceId:   user.id,
        success:      false,
        metadata:     { reason: result.reason },
      });

      const status = result.reason === "grace_period_expired" ? 410 : 409;
      const message = result.reason === "grace_period_expired"
        ? "The 7-day grace period has expired. Your account is being deleted."
        : "No deletion is currently scheduled.";
      return apiError(status, message, { code: result.reason });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    await writeAuditLog(req, {
      userId:       user.id,
      action:       "account_deletion.canceled",
      resourceType: "user",
      resourceId:   user.id,
      success:      false,
      metadata:     { reason: err instanceof Error ? err.message : "unknown" },
    });
    return serverError("Could not cancel deletion. Please try again or contact support.");
  }
}
