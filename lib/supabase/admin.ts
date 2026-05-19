import { createClient } from "@supabase/supabase-js";

/**
 * Service-role Supabase client — AUTH ONLY.
 *
 * After the Cloudflare D1 migration, this client is used exclusively for
 * Supabase Auth admin operations (auth.admin.listUsers, getUserById,
 * signOut, deleteUser, inviteUserByEmail, mfa). No table reads/writes.
 *
 * NEVER import this from a Client Component.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    throw new Error(
      "Missing SUPABASE service-role env vars. Check .env.local."
    );
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
