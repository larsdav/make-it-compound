import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "@/lib/types/db";

/**
 * Server-side Supabase client for use in Server Components, Server Actions,
 * and Route Handlers. Uses the anon key + RLS â€” the user's session is read
 * from cookies via @supabase/ssr.
 */
export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient<Database>(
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
            // `setAll` may be called from a Server Component, where cookies
            // are read-only. Middleware refreshes sessions, so it's safe to
            // swallow this error here.
          }
        },
      },
    }
  );
}
