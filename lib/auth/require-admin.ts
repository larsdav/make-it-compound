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
