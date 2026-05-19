import { createBrowserClient } from "@supabase/ssr";

/**
 * Browser-side Supabase client — AUTH ONLY.
 *
 * Used for magic-link, MFA, and session reads from client components.
 * No DB queries — call our own /api/* routes which hit D1 server-side.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}
