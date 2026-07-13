import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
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

/**
 * Extracts the raw access-token JWT for the current session, WITHOUT
 * trusting `session.user` for identity — callers use this only to decode
 * non-authoritative claims (e.g. the `session_id` used to key the
 * active_sessions mirror). Any actual auth decision must still go through
 * `supabase.auth.getUser()`, which re-verifies against the Supabase Auth
 * server.
 *
 * Wraps `getSession()` (which reads the token straight from cookies rather
 * than re-verifying it) so the SDK's "insecure getSession" console warning
 * is suppressed at this one intentional, safe call site instead of being
 * silenced globally or left to spam logs on every login/session-list call.
 */
/**
 * `supabase.auth.mfa.getAuthenticatorAssuranceLevel()` with the SDK's
 * "insecure getSession()" warning suppressed for this client instance.
 *
 * The SDK derives `nextLevel` by reading `session.user.factors` through a
 * server-side warning proxy, so every call on a fresh per-request client logs
 * the warning once. The call sites that use this helper (post-login routing +
 * the MFA enroll/verify/recovery flow) only route the caller's OWN next step
 * (enroll vs verify vs proceed) — actual enforcement lives in the middleware
 * gate (KV-backed enrollment, lib/auth/mfa-enrollment-cache.ts) and the
 * step-up gates — so the cookie-derived factors are acceptable there and the
 * warning is pure log noise.
 *
 * Suppression flips the same `suppressGetSessionWarning` flag the SDK sets
 * internally after a successful getUser() (per-client, no global console
 * mutation). If a supabase-js bump renames the flag the warning simply comes
 * back — nothing else breaks.
 */
export async function getAssuranceLevelQuiet(supabase: SupabaseClient) {
  (supabase.auth as unknown as { suppressGetSessionWarning?: boolean }).suppressGetSessionWarning = true;
  return supabase.auth.mfa.getAuthenticatorAssuranceLevel();
}

export async function getAccessTokenUnverified(
  supabase: SupabaseClient,
): Promise<string | null> {
  // eslint-disable-next-line no-console -- intentional: silencing the SDK's "insecure getSession()" warning at this one safe call site
  const originalWarn = console.warn;
  // eslint-disable-next-line no-console -- see above
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].includes("getSession()")) return;
    originalWarn(...args);
  };
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token ?? null;
  } finally {
    // eslint-disable-next-line no-console -- restoring the original console.warn
    console.warn = originalWarn;
  }
}
