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
import { getApiUser } from "@/lib/auth/api-user";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { validateBody } from "@/lib/validate";
import { invalidateBrandingForClient } from "@/lib/coach/branding";
import { connectCoachInputSchema } from "@/schemas/domain/coach";
import { rateLimitKv } from "@/lib/rate-limit";
import { enforceClientLimit } from "@/lib/coach/limits";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { writeAuditLog, auditAction } from "@/lib/audit";
import { markCoachOnboardingStep } from "@/lib/coach/onboarding";
import { sendCoachConnectedEmail } from "@/lib/email";
import { apiError, unauthorized, badRequest, notFound, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.connect" });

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
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = await validateBody(req, connectCoachInputSchema);
  if (!parsed.ok) return parsed.response;
  const { code, captchaToken } = parsed.data;

  const env = await getEnvAsync();
  const admin = createAdminClient();

  const captcha = await verifyTurnstileToken(captchaToken, env.TURNSTILE_SECRET_KEY, getIp(req));
  if (!captcha.ok) {
    return badRequest(captcha.error);
  }

  // Resolve code → coach.
  const coach = await env.DB_CORE
    .prepare(
      `SELECT id, full_name, role FROM profiles
       WHERE coach_connection_code = ? AND role IN ('coach','admin')
       LIMIT 1`,
    )
    .bind(code)
    .first<{ id: string; full_name: string | null; role: string }>();

  if (!coach) {
    // Rate-limit failed lookups by IP.
    const limit = await rateLimitKv(env.KV_CACHE, `coach-connect-fail:ip:${getIp(req)}`, MAX_FAILED_PER_HOUR, HOUR_MS);
    void writeAuditLog(req, {
      userId:       user.id,
      action:       "coach.code_lookup_failed",
      resourceType: "coach_connection",
      success:      false,
      metadata:     { code_attempted: code, remaining: limit.remaining },
    });
    if (!limit.allowed) {
      const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
      return rateLimited(retryAfter, "Too many invalid code attempts. Please try again later.");
    }
    return notFound("That code didn't match a coach. Double-check and try again.");
  }

  if (coach.id === user.id) {
    return badRequest("You can't connect to yourself.");
  }

  // Enforce the coach's plan client-cap on this self-serve path too. The
  // invitation flow already gates on enforceClientLimit; the public-code
  // connect path must as well, or a Starter coach's MIC code lets clients
  // connect past the cap (and even connect to a coach with no active
  // subscription). Fail closed on anything but { ok: true }.
  const limitState = await enforceClientLimit(coach.id);
  if (!limitState.ok) {
    const message =
      limitState.reason === "client_limit_reached"
        ? "This coach has reached their client limit. Ask them to upgrade their plan."
        : "This coach isn't accepting new clients right now.";
    return apiError(409, message, { code: "coach_unavailable" });
  }

  // Refuse if there's already an active connection (for this customer).
  const existing = await env.DB_CORE
    .prepare(
      "SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(user.id)
    .first<{ id: string }>();
  if (existing) {
    return apiError(409, "You already have a coach connected. Disconnect them first.", { code: "conflict" });
  }

  // Household-partner check (Gap 2): mirrors createCoachInvitation. If the
  // connecting user's household already has an active client of this coach,
  // they are covered through that partner — block the duplicate connection.
  const connectingProfile = await env.DB_CORE
    .prepare("SELECT household_id FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ household_id: string | null }>();
  if (connectingProfile?.household_id) {
    const householdClient = await env.DB_CORE
      .prepare(
        `SELECT p.id FROM profiles p
         JOIN coach_connections cc ON cc.customer_id = p.id AND cc.status = 'active'
         WHERE p.household_id = ? AND p.id != ? AND cc.coach_id = ?
         LIMIT 1`,
      )
      .bind(connectingProfile.household_id, user.id, coach.id)
      .first<{ id: string }>();
    if (householdClient) {
      return apiError(400, "Your household partner is already connected to this coach.", { code: "household_partner_of_client" });
    }
  }

  const connectionId = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_connections
           (id, customer_id, coach_id, status, invited_at, accepted_at)
         VALUES (?, ?, ?, 'active', ?, ?)`,
      )
      .bind(connectionId, user.id, coach.id, now, now)
      .run();
  } catch {
    return serverError("Could not connect. Please try again.");
  }
  const inserted = { id: connectionId };

  // Drop the cached branding so a Pro coach's "Coached by …" subtitle can
  // appear on the client's next render instead of after the 5-minute TTL.
  void invalidateBrandingForClient(user.id);

  // First active connection completes the coach's onboarding "invite your
  // first client" step (fire-and-forget; no-op after the first).
  void markCoachOnboardingStep(coach.id, "first_client_invited");

  void auditAction({
    userId:       user.id,
    action:       "coach.connected",
    resourceType: "coach_connection",
    resourceId:   inserted.id,
    success:      true,
    // Don't store the raw code in metadata — it remains live + reusable until
    // the coach rotates it. The coach_id is enough to reconstruct the link.
    metadata:     { coach_id: coach.id },
  });

  // Customer + coach name/email lookup for notifications.
  const customerProfile = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();

  const [{ data: coachUser }] = await Promise.all([
    admin.auth.admin.getUserById(coach.id),
  ]);
  const coachEmail = coachUser?.user?.email ?? null;

  const customerEmail = user.email ?? null;
  const customerName  = customerProfile?.full_name ?? customerEmail ?? "A new client";
  const coachName     = coach.full_name ?? "your coach";

  if (customerEmail) {
    void sendCoachConnectedEmail(customerEmail, coachName, "customer").catch((err) => log.error("connected_email_customer_failed", { err }));
  }
  if (coachEmail) {
    void sendCoachConnectedEmail(coachEmail, customerName, "coach").catch((err) => log.error("connected_email_coach_failed", { err }));
  }

  return NextResponse.json({ ok: true, connectionId: inserted.id, coachName });
}
