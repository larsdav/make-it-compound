/**
 * Shared platform-admin gate for `/api/admin/*` routes.
 *
 * Defense-in-depth: requires BOTH the configured `ADMIN_EMAIL`
 * (case-insensitive) AND `profiles.role = 'admin'` in D1 — matching the
 * `/admin/*` middleware gate, the `/api/admin/invite` route, and the admin
 * Server Actions' private `assertAdmin()`. An email-only check is weaker: it
 * trusts the `ADMIN_EMAIL` env value alone, so a misconfigured/leaked value or
 * a role downgrade would not be caught. Requiring the D1 role too means either
 * signal failing closes the route. Fails CLOSED when `ADMIN_EMAIL` is unset.
 *
 * Use in a route after `getApiUser()`:
 *   const user = await getApiUser();
 *   if (!user) return unauthorized();
 *   const env = await getEnvAsync();
 *   if (!(await isPlatformAdmin(user, env))) return forbidden();
 */

import type { D1Database } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";

export async function isPlatformAdmin(
  user: { id: string; email?: string | null },
  env:  CompoundEnv,
): Promise<boolean> {
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail || user.email?.toLowerCase() !== adminEmail) return false;

  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  return profile?.role === "admin";
}

/**
 * Same two-signal platform-admin invariant as `isPlatformAdmin`, but keyed by
 * userId alone (no pre-fetched email) — for callers that only hold an id (e.g.
 * the feature-tier resolver). Reads BOTH `role` and `email` from profiles and
 * requires `role='admin'` AND the row's email matching `ADMIN_EMAIL`. Fails
 * CLOSED when `ADMIN_EMAIL` is unset. Takes a minimal `{ DB_CORE }` so the
 * edge/tier layers can pass their narrow env without importing CompoundEnv.
 *
 * `callerEmail` is an OPTIONAL fast-path (2026-07-10): when the caller already
 * has the verified email for this id (e.g. from an already-authenticated
 * request), passing it lets a mismatch return `false` with ZERO D1 — mirroring
 * `isPlatformAdmin`'s own email-first short-circuit. A match still falls
 * through to the full two-signal D1 check below; email alone never grants the
 * bypass. Omitting the param preserves the exact prior behavior (always hits
 * D1), so every existing call site is unaffected.
 */
export async function isPlatformAdminById(
  userId: string,
  env:    { DB_CORE: D1Database },
  callerEmail?: string | null,
): Promise<boolean> {
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail) return false;

  if (callerEmail !== undefined && (callerEmail ?? "").toLowerCase() !== adminEmail) {
    return false;
  }

  const profile = await env.DB_CORE
    .prepare("SELECT role, email FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ role: string | null; email: string | null }>();
  return profile?.role === "admin" && (profile.email?.toLowerCase() ?? null) === adminEmail;
}
