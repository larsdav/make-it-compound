/**
 * GET /api/household — the caller's household: members + pending invites.
 *
 * REST mirror of the data the web /app/settings/household page assembles
 * server-side (getUserHousehold + getHouseholdMembers). Returns
 * householdId: null when the user is in no household.
 *
 * Member `email` mirrors getHouseholdMembers — empty string; the web view
 * keys off fullName, and surfacing Supabase emails here would require an
 * admin-API round-trip we don't want on this hot path.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { getUserHousehold, getHouseholdMembers } from "@/lib/household";
import type { HouseholdResponse } from "@/schemas/api/responses";

interface InviteRow {
  invited_email: string;
  created_at:    string;
}

export async function GET(): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const household = await getUserHousehold(user.id, env);

  if (!household) {
    return NextResponse.json(
      { householdId: null, members: [], pendingInvites: [] } satisfies HouseholdResponse,
    );
  }

  const [members, invitesRes] = await Promise.all([
    getHouseholdMembers(household.id, env),
    env.DB_CORE
      .prepare(
        `SELECT invited_email, created_at
         FROM household_invitations
         WHERE household_id = ? AND accepted_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .bind(household.id, new Date().toISOString())
      .all<InviteRow>(),
  ]);

  const pendingInvites = (invitesRes.results ?? []).map((r) => ({
    email:  r.invited_email,
    sentAt: r.created_at,
  }));

  // Map getHouseholdMembers (id/avatarKey/role) onto the mobile client's
  // HouseholdMember contract (userId/isOwner).
  const memberRows = members.map((m) => ({
    userId:   m.id,
    email:    m.email,
    fullName: m.fullName,
    isOwner:  m.role === "owner",
    joinedAt: m.joinedAt,
  }));

  const body = { householdId: household.id, members: memberRows, pendingInvites } satisfies HouseholdResponse;
  return NextResponse.json(body);
}
