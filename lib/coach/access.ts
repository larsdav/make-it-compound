/**
 * Coach + admin access primitives — runs on D1.
 *
 *   • assertCoachAccess(userId, customerId) — connection check; admin bypass
 *     only for the verified platform admin (isPlatformAdmin: role='admin'
 *     AND ADMIN_EMAIL match — never bare role='admin').
 *   • resolveCoachInviteCaller(user, env) — the "approved coach profile OR
 *     admin" gate shared by every coach-invite entry point.
 *   • logCoachAccess(input) — append-only write to coach_access_log.
 *   • listConnectedCustomers(coachId) — for /coach and /admin/clients.
 *   • listAllCoaches() — for /admin/coaches with client counts.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
import type { CompoundEnv } from "@/lib/db/env";
import type { CoachAction } from "@/schemas/domain/coach";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.access" });

export interface CoachInviteCaller {
  displayName: string;
  isAdminBypass?: boolean;
}

/**
 * Gate shared by every coach-invite entry point (send/list/resend, web +
 * REST): an approved `coach_profiles` row, or — via the founder admin bypass
 * (isPlatformAdmin, same two-signal invariant as assertCoachAccess) — a
 * synthetic identity using the admin's `profiles.full_name`. Returns null
 * when neither applies (caller should 403/Unauthorized).
 */
export async function resolveCoachInviteCaller(
  user: { id: string; email?: string | null },
  env:  CompoundEnv,
): Promise<CoachInviteCaller | null> {
  const profile = await env.DB_CORE
    .prepare("SELECT display_name, application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ display_name: string; application_status: string }>();
  if (profile?.application_status === "approved") {
    return { displayName: profile.display_name };
  }

  if (await isPlatformAdmin(user, env).catch(() => false)) {
    const admin = await env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ full_name: string | null }>();
    return { displayName: admin?.full_name ?? "Compound", isAdminBypass: true };
  }
  return null;
}

export interface AssertCoachAccessResult {
  ok: boolean;
  isAdminBypass?: boolean;
  connectionId?: string | null;
}

export async function assertCoachAccess(
  requesterId: string,
  customerId: string,
): Promise<AssertCoachAccessResult> {
  if (!requesterId || !customerId) return { ok: false };
  if (requesterId === customerId) return { ok: false };

  const env = await getEnvAsync();

  // Real connection first — admins-who-are-also-coaches see the full view.
  const connection = await env.DB_CORE
    .prepare(
      `SELECT id FROM coach_connections
       WHERE coach_id = ? AND customer_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .bind(requesterId, customerId)
    .first<{ id: string }>();

  if (connection) return { ok: true, connectionId: connection.id };

  // Fall back to admin bypass (AUTH-1): bare role='admin' is NOT sufficient —
  // the bypass requires the same two-signal platform-admin invariant as the
  // /admin gates (profiles.role='admin' AND the verified caller's email
  // matching ADMIN_EMAIL, fail-closed when unset) via isPlatformAdmin. The
  // cheap role read below only short-circuits the common denial path; the
  // email comes from the request's own verified identity (bearer token or
  // session cookie — getApiUser never trusts a spoofable header). If that
  // identity can't be resolved or doesn't belong to requesterId, the bypass
  // fails closed. Coaches with a real connection returned above and never
  // reach this branch.
  const requesterProfile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(requesterId)
    .first<{ role: string }>();
  if (requesterProfile?.role !== "admin") return { ok: false };

  try {
    // Lazy imports keep api-user (and its jose bearer path) out of the module
    // graph for the many routes/tests that import this file.
    const { getApiUser } = await import("@/lib/auth/api-user");
    const requester = await getApiUser();
    if (!requester || requester.id !== requesterId) return { ok: false };

    const { isPlatformAdmin } = await import("@/lib/auth/require-admin");
    if (await isPlatformAdmin(requester, env)) {
      return { ok: true, isAdminBypass: true, connectionId: null };
    }
  } catch {
    // Any identity-resolution failure → no bypass (fail closed).
  }
  return { ok: false };
}

// ── Access log ───────────────────────────────────────────────────────────────

export interface LogCoachAccessInput {
  coachId: string;
  customerId: string;
  action: CoachAction | string;
  isAdmin?: boolean;
  metadata?: Record<string, unknown>;
}

export async function logCoachAccess(input: LogCoachAccessInput): Promise<void> {
  try {
    const action = input.isAdmin ? `ADMIN_${input.action}` : input.action;
    const env = await getEnvAsync();
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_access_log (id, coach_id, customer_id, action, metadata)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        input.coachId,
        input.customerId,
        action,
        JSON.stringify(input.metadata ?? null),
      )
      .run();
  } catch (err) {
    log.error("access_log_write_failed", { coachId: input.coachId, customerId: input.customerId, action: input.action, err });
  }
}

// ── Connected customers ──────────────────────────────────────────────────────

export interface ConnectedCustomer {
  connectionId: string;
  customerId: string;
  fullName: string | null;
  connectedAt: string;
  /** When the client changed their own budget method and the coach hasn't
   *  dismissed the review banner yet (Sprint 5); null once reviewed. */
  methodChangedAt: string | null;
  /** When the client's subscription ended (Gap 5) — the connection is
   *  soft-paused, not removed; cleared automatically on reactivation. */
  subscriptionEndedAt: string | null;
}

export async function listConnectedCustomers(coachId: string): Promise<ConnectedCustomer[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT cc.id, cc.customer_id, cc.accepted_at, cc.created_at,
              cc.method_changed_at, cc.method_changed_reviewed, cc.inactive_at,
              p.full_name
       FROM coach_connections cc
       LEFT JOIN profiles p ON p.id = cc.customer_id
       WHERE cc.coach_id = ? AND cc.status = 'active'
       ORDER BY cc.accepted_at DESC`,
    )
    .bind(coachId)
    .all<{
      id: string;
      customer_id: string;
      accepted_at: string | null;
      created_at: string;
      method_changed_at: string | null;
      method_changed_reviewed: number;
      inactive_at: string | null;
      full_name: string | null;
    }>();

  return (results ?? []).map((row) => ({
    connectionId: row.id,
    customerId: row.customer_id,
    fullName: row.full_name,
    connectedAt: row.accepted_at ?? row.created_at,
    methodChangedAt:
      row.method_changed_at && row.method_changed_reviewed === 0 ? row.method_changed_at : null,
    subscriptionEndedAt: row.inactive_at,
  }));
}

// ── All coaches (admin-only) ────────────────────────────────────────────────

export interface CoachSummary {
  id: string;
  fullName: string | null;
  role: string;
  coachConnectionCode: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  clientCount: number;
}

export async function listAllCoaches(): Promise<CoachSummary[]> {
  const env = await getEnvAsync();

  // Single roll-up query — every coach/admin + their active client count.
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id, p.full_name, p.role, p.coach_connection_code,
              p.last_active_at, p.created_at,
              (SELECT COUNT(*) FROM coach_connections cc
                WHERE cc.coach_id = p.id AND cc.status = 'active') AS client_count
       FROM profiles p
       WHERE p.role IN ('coach','admin')
       ORDER BY p.created_at ASC`,
    )
    .all<{
      id: string;
      full_name: string | null;
      role: string;
      coach_connection_code: string | null;
      last_active_at: string | null;
      created_at: string;
      client_count: number;
    }>();

  return (results ?? []).map((c) => ({
    id: c.id,
    fullName: c.full_name,
    role: c.role,
    coachConnectionCode: c.coach_connection_code,
    lastActiveAt: c.last_active_at,
    createdAt: c.created_at,
    clientCount: c.client_count,
  }));
}

// ── Pending applications (admin-only) ────────────────────────────────────────

export interface PendingApplication {
  id: string;
  displayName: string;
  email: string | null;
  practiceDescription: string | null;
  submittedAt: string | null;
  applicationStatus: string;
  /** Methodology answer from /coaches/apply. Null = "Not sure yet"/unanswered. */
  preferredBudgetMethod: string | null;
  /** Client-choice answer. Null = unanswered (vs explicit yes/no). */
  preferredAllowClientChoice: boolean | null;
}

export async function listPendingApplications(): Promise<PendingApplication[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT cp.id, cp.display_name, cp.email,
              cp.practice_description, cp.submitted_at, cp.application_status,
              cp.preferred_budget_method, cp.preferred_allow_client_choice
       FROM coach_profiles cp
       WHERE cp.application_status IN ('pending','rejected')
       ORDER BY cp.submitted_at ASC`,
    )
    .all<{
      id: string;
      display_name: string;
      email: string | null;
      practice_description: string | null;
      submitted_at: string | null;
      application_status: string;
      preferred_budget_method: string | null;
      preferred_allow_client_choice: number | null;
    }>();

  return (results ?? []).map((r) => ({
    id: r.id,
    displayName: r.display_name,
    email: r.email,
    practiceDescription: r.practice_description,
    submittedAt: r.submitted_at,
    applicationStatus: r.application_status,
    preferredBudgetMethod: r.preferred_budget_method,
    preferredAllowClientChoice:
      r.preferred_allow_client_choice === null ? null : r.preferred_allow_client_choice === 1,
  }));
}

export async function pendingApplicationCount(): Promise<number> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT COUNT(*) AS n FROM coach_profiles WHERE application_status = 'pending'")
    .first<{ n: number }>();
  return row?.n ?? 0;
}
