/**
 * POST /api/coach/disconnect
 *
 * Customer-initiated removal of their active coach connection. No body — the
 * connection is identified by (auth.uid() as customer, currently active).
 *
 * Effect:
 *   • set coach_connections.status = 'removed', removed_at = now
 *   • audit log + emails to both sides
 *   • Coach immediately loses access (RLS via is_coach_of looks for
 *     status='active'; the next /coach/[id] hit 404s)
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { auditAction } from "@/lib/audit";
import { sendCoachDisconnectedEmail } from "@/lib/email";

export async function POST(_req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();

  const { data: connection } = await admin
    .from("coach_connections")
    .select("id, coach_id")
    .eq("customer_id", user.id)
    .eq("status", "active")
    .maybeSingle();

  if (!connection) {
    return NextResponse.json({ error: "No active coach connection." }, { status: 404 });
  }

  const { error: updateErr } = await admin
    .from("coach_connections")
    .update({ status: "removed", removed_at: new Date().toISOString() })
    .eq("id", connection.id);

  if (updateErr) {
    return NextResponse.json({ error: "Could not disconnect. Please try again." }, { status: 500 });
  }

  void auditAction({
    userId:       user.id,
    action:       "coach.disconnected",
    resourceType: "coach_connection",
    resourceId:   connection.id,
    success:      true,
    metadata:     { coach_id: connection.coach_id },
  });

  // Email both sides best-effort.
  const [{ data: coachProfile }, { data: customerProfile }, { data: coachUser }] = await Promise.all([
    admin.from("profiles").select("full_name").eq("id", connection.coach_id).maybeSingle(),
    admin.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
    admin.auth.admin.getUserById(connection.coach_id),
  ]);

  const customerEmail = user.email ?? null;
  const coachEmail    = coachUser?.user?.email ?? null;
  const coachName     = coachProfile?.full_name ?? "your coach";
  const customerName  = customerProfile?.full_name ?? customerEmail ?? "A client";

  if (customerEmail) void sendCoachDisconnectedEmail(customerEmail, coachName, "customer").catch(() => undefined);
  if (coachEmail)    void sendCoachDisconnectedEmail(coachEmail, customerName, "coach").catch(() => undefined);

  return NextResponse.json({ ok: true });
}
