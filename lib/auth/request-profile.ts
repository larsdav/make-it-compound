/**
 * Fast profile lookup for server components on portal routes.
 *
 * Middleware stamps a compact JSON shape onto `x-mic-profile` after its
 * profile/subscription pre-check, so pages that just need tz, full_name,
 * role, or avatar key can skip a D1 round-trip.
 *
 * The header is request-scoped — never cache the result across requests.
 * If the header is missing (marketing routes, internal redirects), this
 * returns null and callers should fall back to a direct profiles read.
 */

import { headers } from "next/headers";

export interface RequestProfile {
  role:              string | null;
  preferredTimezone: string | null;
  fullName:          string | null;
  avatarR2Key:       string | null;
  householdId:       string | null;
}

interface PackedProfile {
  r:  string | null;
  tz: string | null;
  fn: string | null;
  av: string | null;
  hh: string | null;
}

export async function getRequestProfile(): Promise<RequestProfile | null> {
  try {
    const h = await headers();
    const raw = h.get("x-mic-profile");
    if (!raw) return null;
    const p = JSON.parse(raw) as PackedProfile;
    return {
      role:              p.r,
      preferredTimezone: p.tz,
      fullName:          p.fn,
      avatarR2Key:       p.av,
      householdId:       p.hh,
    };
  } catch {
    return null;
  }
}
