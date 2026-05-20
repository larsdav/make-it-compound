/**
 * Canonical auth-resolution helper for /api/* routes.
 *
 * Why a second helper (vs. `getRequestUser` in @/lib/auth/request-user):
 *   • The middleware matcher in `middleware.ts` deliberately excludes
 *     `/api/*` (routes enforce their own auth, and middleware adds latency
 *     to every webhook + cron call). So the `x-mic-user-id` headers that
 *     `getRequestUser` reads are NEVER set on API requests — the fallback
 *     path runs every time.
 *   • This helper wraps `supabase.auth.getUser()` once with the consistent
 *     `{ id, email }` shape used everywhere else, and folds the
 *     "unauthenticated → 401" check into a single conditional so callers
 *     don't have to.
 *
 * Usage:
 *
 *     const user = await getApiUser();
 *     if (!user) return apiError(401, "Unauthorized");
 *     // ...user.id is the verified caller
 */

import { createClient } from "@/lib/auth/server";

export interface ApiUser {
  id:    string;
  email: string;
}

/**
 * Returns the verified Supabase user for the current API request, or null
 * if unauthenticated. Always hits Supabase — never trust a header or
 * request param to identify the caller.
 */
export async function getApiUser(): Promise<ApiUser | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  return { id: user.id, email: user.email ?? "" };
}
