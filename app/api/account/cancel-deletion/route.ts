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
import { createClient } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/audit";
import { cancelDeletion } from "@/lib/lifecycle/deletion";

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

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
      return NextResponse.json({ error: message }, { status });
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
    return NextResponse.json(
      { error: "Could not cancel deletion. Please try again or contact support." },
      { status: 500 },
    );
  }
}
