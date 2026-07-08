"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { assertCoachAccess } from "@/lib/coach/access";
import { sendCoachNudgeEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.actions" });

const NUDGE_COOLDOWN_HOURS = 168; // 7 days

/**
 * Coach-initiated "Nudge" — sends a check-in email to a client who's gone
 * quiet. Rate-limited to one per (coach, client) per week via audit_log
 * (action='coach.nudge_sent').
 *
 * Visible on the /coach dashboard for any client whose last_active_at is
 * >14 days old or null.
 */
export async function nudgeClient(
  customerId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  // Reuses the coach-access check so admins-via-bypass + non-connected
  // coaches both bounce. Returns 404-equivalent here as a soft error.
  const access = await assertCoachAccess(user.id, customerId);
  // Refuse the platform-admin bypass for this side-effecting action: admin
  // bypass is read-only, so an admin must not emit a coach-relationship nudge
  // email to an arbitrary user. Matches the REST twin (POST
  // /api/coach/clients/[clientId]/nudge) and the comment above.
  if (!access.ok || access.isAdminBypass) return { ok: false, error: "Client not connected" };

  const env = await getEnvAsync();

  // Cooldown check — look for the most recent nudge from this coach to this
  // client in audit_log.
  const recent = await env.DB_AUDIT
    .prepare(
      `SELECT created_at FROM audit_log
       WHERE user_id = ? AND action = 'coach.nudge_sent' AND resource_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(user.id, customerId)
    .first<{ created_at: string }>();
  if (recent) {
    const hoursAgo = (Date.now() - new Date(recent.created_at).getTime()) / 3_600_000;
    if (hoursAgo < NUDGE_COOLDOWN_HOURS) {
      const remaining = Math.ceil((NUDGE_COOLDOWN_HOURS - hoursAgo) / 24);
      return { ok: false, error: `Already nudged this client recently. Try again in ${remaining} day${remaining === 1 ? "" : "s"}.` };
    }
  }

  const admin = createAdminClient();

  // Look up coach name + client email + last active timestamp in one trip each.
  const [coachRow, clientProfile, clientAuth] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ full_name: string | null }>(),
    env.DB_CORE
      .prepare("SELECT full_name, last_active_at FROM profiles WHERE id = ? LIMIT 1")
      .bind(customerId)
      .first<{ full_name: string | null; last_active_at: string | null }>(),
    // Email lives on Supabase auth.users; the service-role admin client
    // pulls it. If unavailable, fail gracefully.
    admin.auth.admin.getUserById(customerId).catch(() => null),
  ]);

  const clientEmail = clientAuth?.data?.user?.email;
  if (!clientEmail) return { ok: false, error: "Client email unavailable" };

  const daysInactive = clientProfile?.last_active_at
    ? Math.floor((Date.now() - new Date(clientProfile.last_active_at).getTime()) / 86_400_000)
    : null;

  try {
    await sendCoachNudgeEmail({
      clientEmail,
      clientName:   clientProfile?.full_name ?? null,
      coachName:    coachRow?.full_name ?? "Your coach",
      daysInactive,
    });
  } catch (err) {
    log.error("nudge_email_failed", { coachId: user.id, customerId, err });
    return { ok: false, error: "Failed to send email — try again later" };
  }

  void auditAction({
    userId:       user.id,
    action:       "coach.nudge_sent",
    resourceType: "client",
    resourceId:   customerId,
    success:      true,
    metadata:     { days_inactive: daysInactive },
  });

  revalidatePath("/coach");
  return { ok: true };
}
