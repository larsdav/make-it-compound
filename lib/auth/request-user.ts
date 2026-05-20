/**
 * Fast user lookup for server components.
 *
 * The middleware already runs `supabase.auth.getUser()` on every
 * authenticated request and stamps the verified user id + email onto the
 * request headers (`x-mic-user-id`, `x-mic-user-email`). Server components
 * read from those headers instead of running `getUser()` again — the
 * second call is an HTTP round-trip to Supabase that adds 100-300ms per
 * navigation.
 *
 * If the headers are missing (e.g. an internal redirect that bypasses
 * middleware), fall back to the original `createClient().auth.getUser()`.
 * That keeps every existing route working but pays the cost only when the
 * fast path doesn't fire.
 */

import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";

export interface RequestUser {
  id:    string;
  email: string;
}

/**
 * Returns the authenticated user for the current request, or null if the
 * caller is unauthenticated.
 */
export async function getRequestUser(): Promise<RequestUser | null> {
  const h = await headers();
  const id    = h.get("x-mic-user-id");
  const email = h.get("x-mic-user-email");
  if (id) return { id, email: email ?? "" };

  // Fallback — middleware didn't fire or didn't stamp headers.
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  return { id: user.id, email: user.email ?? "" };
}
