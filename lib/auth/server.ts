import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.server" });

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
                log.info("verifier_cookie_set", {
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
            // Next.js throws "Cookies can only be modified in a Server
            // Action or Route Handler" when setAll runs during a Server
            // Component render, where the cookie store is read-only.
            // That case is expected and benign — middleware owns session
            // refresh, so the SDK's rewrite here is a no-op. Keep it out
            // of Sentry; anything ELSE thrown from a context where writes
            // should work (Server Action / Route Handler) is a real
            // failure that would silently break PKCE, so it stays error.
            const isReadOnlyContext =
              err instanceof Error &&
              err.message.includes("Cookies can only be modified");
            if (isReadOnlyContext) {
              log.debug("set_all_readonly_context", {
                cookieNames: cookiesToSet.map((c) => c.name),
              });
            } else {
              log.error("set_all_threw", {
                err,
                cookieNames: cookiesToSet.map((c) => c.name),
              });
            }
          }
        },
      },
    }
  );
}
