/**
 * POST /api/coach/connect
 *
 * Body: { code: "MIC-XXXXXX" }
 *
 * Customer-initiated connect to a coach. Rate-limited to mitigate code
 * enumeration: max 5 failed lookups per IP per hour. Successful matches
 * don't burn the limit.
 *
 * On success:
 *   1. Insert an active coach_connections row
 *   2. Audit log
 *   3. Email both sides
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { validateBody } from "@/lib/validate";
import { connectCoachInputSchema } from "@/schemas/domain/coach";
import { rateLimit } from "@/lib/rate-limit";
import { writeAuditLog, auditAction } from "@/lib/audit";
import { sendCoachConnectedEmail } from "@/lib/email";

const HOUR_MS = 60 * 60 * 1000;
const MAX_FAILED_PER_HOUR = 5;

function getIp(req: NextRequest): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = await validateBody(req, connectCoachInputSchema);
  if (!parsed.ok) return parsed.response;
  const { code } = parsed.data;

  const admin = createAdminClient();

  // Resolve code → coach. Service role bypasses RLS for the lookup.
  const { data: coach } = await admin
    .from("profiles")
    .select("id, full_name, role")
    .eq("coach_connection_code", code)
    .in("role", ["coach", "admin"])
    .maybeSingle();

  if (!coach) {
    // Rate-limit failed lookups by IP.
    const limit = rateLimit(`coach-connect-fail:ip:${getIp(req)}`, MAX_FAILED_PER_HOUR, HOUR_MS);
    void writeAuditLog(req, {
      userId:       user.id,
      action:       "coach.code_lookup_failed",
      resourceType: "coach_connection",
      success:      false,
      metadata:     { code_attempted: code, remaining: limit.remaining },
    });
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many invalid code attempts. Please try again later." },
        { status: 429 },
      );
    }
    return NextResponse.json({ error: "That code didn't match a coach. Double-check and try again." }, { status: 404 });
  }

  if (coach.id === user.id) {
    return NextResponse.json({ error: "You can't connect to yourself." }, { status: 400 });
  }

  // Refuse if there's already an active connection (for this customer).
  const { data: existing } = await admin
    .from("coach_connections")
    .select("id")
    .eq("customer_id", user.id)
    .eq("status", "active")
    .maybeSingle();
  if (existing) {
    return NextResponse.json(
      { error: "You already have a coach connected. Disconnect them first." },
      { status: 409 },
    );
  }

  const { data: inserted, error: insertErr } = await admin
    .from("coach_connections")
    .insert({
      customer_id:  user.id,
      coach_id:     coach.id,
      status:       "active",
      invited_at:   new Date().toISOString(),
      accepted_at:  new Date().toISOString(),
    })
    .select("id")
    .single();

  if (insertErr) {
    return NextResponse.json({ error: "Could not connect. Please try again." }, { status: 500 });
  }

  void auditAction({
    userId:       user.id,
    action:       "coach.connected",
    resourceType: "coach_connection",
    resourceId:   inserted.id,
    success:      true,
    metadata:     { coach_id: coach.id, code },
  });

  // Customer + coach name/email lookup for notifications.
  const { data: customerProfile } = await admin
    .from("profiles").select("full_name").eq("id", user.id).maybeSingle();

  const [{ data: coachUser }] = await Promise.all([
    admin.auth.admin.getUserById(coach.id),
  ]);
  const coachEmail = coachUser?.user?.email ?? null;

  const customerEmail = user.email ?? null;
  const customerName  = customerProfile?.full_name ?? customerEmail ?? "A new client";
  const coachName     = coach.full_name ?? "your coach";

  if (customerEmail) {
    void sendCoachConnectedEmail(customerEmail, coachName, "customer").catch(() => undefined);
  }
  if (coachEmail) {
    void sendCoachConnectedEmail(coachEmail, customerName, "coach").catch(() => undefined);
  }

  return NextResponse.json({ ok: true, connectionId: inserted.id, coachName });
}
