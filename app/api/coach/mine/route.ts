/**
 * GET /api/coach/mine
 *
 * The caller's connected coach, or `{ coach: null }` when none. Mobile's
 * coach tab uses this to pick between the connected-coach state and the
 * find-a-coach directory state.
 *
 * Privacy: same reduction as GET /api/coaches/directory — first name +
 * last initial, public bio/specialties/booking URL, public avatar. The
 * coach's email and full last name never leave the API.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { r2Url } from "@/lib/r2-public-url";
import { logger } from "@/lib/log";
import type { CoachMineResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.mine" });

interface MyCoachRow {
  coach_id:              string;
  accepted_at:           string | null;
  created_at:            string;
  display_name:          string | null;
  short_bio:             string | null;
  bio:                   string | null;
  specialties:           string | null;
  booking_url:           string | null;
  avatar_r2_key:         string | null;
  profile_avatar_r2_key: string | null;
  profile_full_name:     string | null;
}

function splitName(displayName: string): { firstName: string; lastInitial: string } {
  const parts = displayName.trim().split(/\s+/);
  return {
    firstName:   parts[0] ?? displayName,
    lastInitial: parts.length > 1 ? (parts[parts.length - 1]?.[0]?.toUpperCase() ?? "") : "",
  };
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const row = await env.DB_CORE
      .prepare(
        `SELECT cc.coach_id, cc.accepted_at, cc.created_at,
                cp.display_name, cp.short_bio, cp.bio, cp.specialties,
                cp.booking_url, cp.avatar_r2_key,
                p.avatar_r2_key AS profile_avatar_r2_key,
                p.full_name     AS profile_full_name
         FROM coach_connections cc
         LEFT JOIN coach_profiles cp ON cp.id = cc.coach_id
         LEFT JOIN profiles p ON p.id = cc.coach_id
         WHERE cc.customer_id = ? AND cc.status = 'active'
         LIMIT 1`,
      )
      .bind(user.id)
      .first<MyCoachRow>();

    if (!row) {
      return jsonPrivate({ coach: null } satisfies CoachMineResponse);
    }

    const name = row.display_name ?? row.profile_full_name ?? "Your coach";
    const { firstName, lastInitial } = splitName(name);
    let specialties: string[] = [];
    try { specialties = JSON.parse(row.specialties ?? "[]") as string[]; } catch { /* keep [] */ }
    const avatarKey = row.avatar_r2_key ?? row.profile_avatar_r2_key;

    const body = {
      coach: {
        id:          row.coach_id,
        firstName,
        lastInitial,
        bio:         (row.short_bio ?? row.bio ?? "").slice(0, 280),
        specialties,
        bookingUrl:  row.booking_url ?? "",
        avatarUrl:   avatarKey ? r2Url(avatarKey) : null,
        connectedAt: row.accepted_at ?? row.created_at,
      },
    } satisfies CoachMineResponse;
    return jsonPrivate(body);
  } catch (err) {
    log.error("mine_failed", { userId: user.id, err });
    return serverError();
  }
}
