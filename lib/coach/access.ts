/**
 * Coach + admin access primitives.
 *
 *   • assertCoachAccess(userId, customerId)
 *       Returns { ok, isAdminBypass?, connectionId? }.
 *       — Admin role (the single ADMIN_EMAIL user) gets ok=true regardless of
 *         coach_connections state. isAdminBypass=true so the caller can log
 *         the access with an ADMIN_ prefix.
 *       — Coach role requires an active coach_connections row.
 *       — Anyone else: ok=false.
 *
 *   • logCoachAccess(input)
 *       Append-only write to coach_access_log. Pass isAdmin=true to prefix
 *       the action with "ADMIN_" so admin-bypass accesses are distinguishable
 *       from regular coach accesses in the customer's transparency log.
 *
 *   • listConnectedCustomers(coachId)
 *       For the /coach dashboard AND /admin/clients — both filter to the
 *       coach's own active connections. Admin's "personal clients" appear
 *       in this list when customers connect via admin's coach code.
 *
 *   • listAllCoaches()
 *       For /admin/coaches — every profile with role IN ('coach', 'admin').
 *       Coaches are not a separate table; we query the role.
 *
 * Spec rule: on any gate failure, callers surface 404 (not 403) so coaches
 * can't enumerate which customers exist.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type { CoachAction } from "@/schemas/domain/coach";
import type { Json } from "@/supabase/types";

export interface AssertCoachAccessResult {
  ok:             boolean;
  /** True when admin role granted access without a coach_connections row. */
  isAdminBypass?: boolean;
  /** The connection row id when present; null on admin bypass. */
  connectionId?:  string | null;
}

/**
 * Returns ok=true iff:
 *   • there's an active coach_connections row between requester and customer
 *     (treated as a true coach view — session notes visible, no ADMIN_ prefix
 *     on the access log), OR
 *   • the requester has role 'admin' (platform admin can view any customer
 *     via admin-bypass — notes hidden, access logged with ADMIN_ prefix)
 *
 * Precedence matters: if the admin ALSO happens to be the coach (a single
 * person wearing both hats in this product), the connection check fires
 * first so they get the full coach experience instead of admin-bypass. The
 * bypass path only triggers when admin is viewing a customer they don't
 * have a connection to.
 *
 * Does NOT throw — caller decides whether to 404 or proceed.
 */
export async function assertCoachAccess(
  requesterId: string,
  customerId: string,
): Promise<AssertCoachAccessResult> {
  if (!requesterId || !customerId) return { ok: false };

  // Block self-view through the coach UI to keep semantics clean.
  if (requesterId === customerId) return { ok: false };

  const admin = createAdminClient();

  // 1. Try the real connection first. An admin who is also the coach for
  //    this customer will hit this branch and see the full coach view.
  const { data: connection } = await admin
    .from("coach_connections")
    .select("id, status")
    .eq("coach_id", requesterId)
    .eq("customer_id", customerId)
    .eq("status", "active")
    .maybeSingle();

  if (connection) return { ok: true, connectionId: connection.id };

  // 2. Fall back to admin-bypass. Privacy boundary remains: session notes
  //    are hidden (handled by the caller) and access is logged with the
  //    ADMIN_ prefix.
  const { data: requesterProfile } = await admin
    .from("profiles")
    .select("role")
    .eq("id", requesterId)
    .maybeSingle();

  if (requesterProfile?.role === "admin") {
    return { ok: true, isAdminBypass: true, connectionId: null };
  }

  return { ok: false };
}

// ── Access log ───────────────────────────────────────────────────────────────

export interface LogCoachAccessInput {
  coachId:    string;
  customerId: string;
  action:     CoachAction | string;
  /** True when this access was granted by admin bypass — prefixes action with ADMIN_. */
  isAdmin?:   boolean;
  metadata?:  Record<string, unknown>;
}

/**
 * Append-only access-log insert. Best-effort — never throws back to the caller.
 *
 * When isAdmin is true, the action is prefixed with `ADMIN_` so the customer's
 * transparency log shows clearly when the platform admin (rather than a
 * connected coach) viewed their data.
 */
export async function logCoachAccess(input: LogCoachAccessInput): Promise<void> {
  try {
    const action = input.isAdmin ? `ADMIN_${input.action}` : input.action;
    const admin = createAdminClient();
    await admin.from("coach_access_log").insert({
      coach_id:    input.coachId,
      customer_id: input.customerId,
      action,
      metadata:    (input.metadata ?? null) as Json,
    });
  } catch (err) {
    console.error("[coach/access-log] write failed:", err instanceof Error ? err.message : err);
  }
}

// ── Connected customers (coach + admin's personal clients) ──────────────────

export interface ConnectedCustomer {
  connectionId:    string;
  customerId:      string;
  fullName:        string | null;
  connectedAt:     string;
}

export async function listConnectedCustomers(coachId: string): Promise<ConnectedCustomer[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("coach_connections")
    .select("id, customer_id, accepted_at, created_at, profiles!coach_connections_customer_id_fkey(full_name)")
    .eq("coach_id", coachId)
    .eq("status", "active")
    .order("accepted_at", { ascending: false });

  if (error || !data) return [];

  return data.map((row) => {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    return {
      connectionId: row.id,
      customerId:   row.customer_id,
      fullName:     (profile as { full_name?: string | null } | null)?.full_name ?? null,
      connectedAt:  row.accepted_at ?? row.created_at,
    };
  });
}

// ── All coaches (admin-only) ─────────────────────────────────────────────────

export interface CoachSummary {
  id:                  string;
  fullName:            string | null;
  role:                string;
  coachConnectionCode: string | null;
  lastActiveAt:        string | null;
  createdAt:           string;
  clientCount:         number;
}

/**
 * Returns every profile with role 'coach' or 'admin' along with their
 * active-client count. Used by /admin/coaches.
 *
 * Coaches are NOT a separate table — this is a query over profiles.
 */
export async function listAllCoaches(): Promise<CoachSummary[]> {
  const admin = createAdminClient();

  const { data: coaches, error } = await admin
    .from("profiles")
    .select("id, full_name, role, coach_connection_code, last_active_at, created_at")
    .in("role", ["coach", "admin"])
    .order("created_at", { ascending: true });

  if (error || !coaches) return [];

  const summaries = await Promise.all(
    coaches.map(async (c) => {
      const { count } = await admin
        .from("coach_connections")
        .select("id", { count: "exact", head: true })
        .eq("coach_id", c.id)
        .eq("status", "active");
      return {
        id:                  c.id,
        fullName:            c.full_name,
        role:                c.role,
        coachConnectionCode: c.coach_connection_code,
        lastActiveAt:        c.last_active_at,
        createdAt:           c.created_at,
        clientCount:         count ?? 0,
      };
    }),
  );

  return summaries;
}
