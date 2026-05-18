/**
 * Coach access primitives.
 *
 *   • assertCoachAccess(coachId, customerId) — server-side gate. Throws if
 *     the coach has no active connection to the customer. Used by every
 *     /coach/[customerId] surface and any coach-scoped API route.
 *
 *   • logCoachAccess(...) — append-only access log write.
 *
 *   • listConnectedCustomers(coachId) — for the /coach dashboard.
 *
 * Spec rule: if any gate check fails we surface 404, not 403, so a coach
 * can't enumerate which customers exist.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type { CoachAction } from "@/schemas/domain/coach";
import type { Json } from "@/supabase/types";

export interface AssertCoachAccessResult {
  ok: boolean;
  /** The connection row id, useful for logging. */
  connectionId?: string;
}

/**
 * Returns ok=true iff there's an active coach_connection between the two
 * users. Does NOT throw — caller decides whether to 404 or proceed.
 */
export async function assertCoachAccess(
  coachId: string,
  customerId: string,
): Promise<AssertCoachAccessResult> {
  if (!coachId || !customerId || coachId === customerId) {
    return { ok: false };
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("coach_connections")
    .select("id, status")
    .eq("coach_id", coachId)
    .eq("customer_id", customerId)
    .eq("status", "active")
    .maybeSingle();

  if (error || !data) return { ok: false };
  return { ok: true, connectionId: data.id };
}

/** Append-only access-log insert. Best-effort — never throws back to the caller. */
export async function logCoachAccess(input: {
  coachId:    string;
  customerId: string;
  action:     CoachAction | string;
  metadata?:  Record<string, unknown>;
}): Promise<void> {
  try {
    const admin = createAdminClient();
    await admin.from("coach_access_log").insert({
      coach_id:    input.coachId,
      customer_id: input.customerId,
      action:      input.action,
      metadata:    (input.metadata ?? null) as Json,
    });
  } catch (err) {
    console.error("[coach/access-log] write failed:", err instanceof Error ? err.message : err);
  }
}

// ── Connected customers (coach dashboard) ────────────────────────────────────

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
