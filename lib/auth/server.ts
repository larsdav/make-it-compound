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
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options);
              // Diagnostic — track verifier cookie writes so we can tell
              // whether the SDK actually persisted it when signInWithOtp
              // ran. Logs only the name + presence flag, never the value.
              if (name.includes("code-verifier")) {
                console.log("[auth/server] setAll: wrote verifier cookie", {
                  name,
                  hasValue: Boolean(value),
                  maxAge: (options as { maxAge?: number } | undefined)?.maxAge,
                  sameSite: (options as { sameSite?: string } | undefined)?.sameSite,
                  secure: (options as { secure?: boolean } | undefined)?.secure,
                  domain: (options as { domain?: string } | undefined)?.domain,
                });
              }
            });
          } catch (err) {
            // setAll may run from a Server Component where cookies are
            // read-only. Middleware refreshes sessions, so swallow — but
            // log so we can see if it's failing in a Server Action
            // context (which would silently break PKCE).
            console.error("[auth/server] setAll threw:", {
              message: err instanceof Error ? err.message : String(err),
              cookieNames: cookiesToSet.map((c) => c.name),
            });
          }
        },
      },
    }
  );
}
