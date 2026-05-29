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

import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getApiUser } from "@/lib/auth/api-user";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { sendCoachDisconnectedEmail } from "@/lib/email";
import { invalidateBrandingForClient } from "@/lib/coach/branding";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.disconnect" });

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const admin = createAdminClient();

  const connection = await env.DB_CORE
    .prepare(
      "SELECT id, coach_id FROM coach_connections " +
      "WHERE customer_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(user.id)
    .first<{ id: string; coach_id: string }>();

  if (!connection) return notFound("No active coach connection.");

  const updateRes = await env.DB_CORE
    .prepare(
      "UPDATE coach_connections SET status = 'removed', removed_at = ?, " +
      "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
    .bind(new Date().toISOString(), connection.id)
    .run();

  if (!updateRes.success) return serverError("Could not disconnect. Please try again.");

  // Drop the cached branding so "Coached by …" disappears on the next render.
  void invalidateBrandingForClient(user.id);

  // Audit + email side effects must survive the response. Without
  // ctx.waitUntil the Workers runtime kills floating promises the
  // moment the JSON response resolves — the audit log entry and the
  // both-sides notification emails would silently drop.
  const cfCtx = await getCloudflareContext({ async: true });
  const sideEffects = (async () => {
    await auditAction({
      userId:       user.id,
      action:       "coach.disconnected",
      resourceType: "coach_connection",
      resourceId:   connection.id,
      success:      true,
      metadata:     { coach_id: connection.coach_id },
    });

    const [coachProfile, customerProfile, { data: coachUser }] = await Promise.all([
      env.DB_CORE.prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
        .bind(connection.coach_id).first<{ full_name: string | null }>(),
      env.DB_CORE.prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id).first<{ full_name: string | null }>(),
      admin.auth.admin.getUserById(connection.coach_id),
    ]);

    const customerEmail = user.email ?? null;
    const coachEmail    = coachUser?.user?.email ?? null;
    const coachName     = coachProfile?.full_name ?? "your coach";
    const customerName  = customerProfile?.full_name ?? customerEmail ?? "A client";

    await Promise.all([
      customerEmail ? sendCoachDisconnectedEmail(customerEmail, coachName,    "customer").catch((err) => log.error("disconnected_email_customer_failed", { err })) : null,
      coachEmail    ? sendCoachDisconnectedEmail(coachEmail,    customerName, "coach"   ).catch((err) => log.error("disconnected_email_coach_failed", { err })) : null,
    ]);
  })().catch((err) => {
    log.error("side_effects_failed", { connectionId: connection.id, err });
  });

  if (cfCtx.ctx?.waitUntil) cfCtx.ctx.waitUntil(sideEffects);

  return NextResponse.json({ ok: true });
}
