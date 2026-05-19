import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * Server-side Supabase client — AUTH ONLY.
 *
 * After the D1 migration this is used exclusively for supabase.auth.*
 * (magic link, session refresh, MFA). All data access happens through
 * env.DB_* via getEnvAsync().
 */
export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll may run from a Server Component where cookies are
            // read-only. Middleware refreshes sessions, so swallow.
          }
        },
      },
    }
  );
}
