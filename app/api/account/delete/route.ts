/**
 * POST /api/account/delete
 *
 * Schedules account deletion for 7 days from now (the grace window).
 * Does NOT hard-delete inline. The grace period gives users a chance to
 * recover; the actual erase is done by the cron worker at
 * /api/jobs/hard-delete.
 *
 * Steps:
 *   1. Validate session and the type-to-confirm phrase
 *   2. scheduleDeletion() — sets the timestamps, revokes sessions globally,
 *      sends the "scheduled" confirmation email
 *   3. Redirect to /auth/deletion-scheduled where the user can cancel
 *
 * Idempotent — calling twice within the grace window preserves the original
 * scheduled date rather than extending it.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/audit";
import { validateBody } from "@/lib/validate";
import { accountDeleteRequestSchema } from "@/schemas/api";
import { scheduleDeletion } from "@/lib/lifecycle/deletion";

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Type-to-confirm prevents accidental deletion.
  const parsed = await validateBody(req, accountDeleteRequestSchema);
  if (!parsed.ok) return parsed.response;

  // Log intent before doing anything destructive.
  await writeAuditLog(req, {
    userId:       user.id,
    action:       "account_deletion.initiated",
    resourceType: "user",
    resourceId:   user.id,
    success:      true,
  });

  try {
    const result = await scheduleDeletion(user.id, user.email ?? "");
    return NextResponse.redirect(new URL("/auth/deletion-scheduled", req.url), {
      status: 303,
      headers: { "X-Deletion-Scheduled-At": result.scheduledAt },
    });
  } catch (err) {
    await writeAuditLog(req, {
      userId:       user.id,
      action:       "account_deletion.failed",
      resourceType: "user",
      resourceId:   user.id,
      success:      false,
      metadata:     { reason: err instanceof Error ? err.message : "unknown" },
    });
    return NextResponse.json(
      { error: "Could not schedule deletion. Please try again or contact support." },
      { status: 500 },
    );
  }
}
