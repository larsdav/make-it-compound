import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/db";

/**
 * Service-role Supabase client â€” BYPASSES Row-Level Security.
 *
 * Use ONLY inside server-side Route Handlers and Server Actions for
 * privileged operations:
 *   - creating invites
 *   - processing Plaid webhooks
 *   - background sync jobs
 *
 * NEVER import this from a Client Component or expose its result to the browser.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    throw new Error(
      "Missing SUPABASE service-role env vars. Check .env.local."
    );
  }

  return createClient<Database>(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
