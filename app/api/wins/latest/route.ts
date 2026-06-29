/**
 * GET    /api/wins/latest  — fetch this week's win (or null) + dismiss state
 * DELETE /api/wins/latest  — mark this week's banner dismissed (KV-scoped)
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { mondayOfThisWeek } from "@/lib/wins/detector";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

const WEEK_TTL_SECONDS = 8 * 24 * 60 * 60; // expire just past 7 days

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env       = await getEnvAsync();
  const weekStart = mondayOfThisWeek();

  // Wins are detected per-user, but any household member's win is shared
  // with the rest of the household. Pick the highest-priority one this
  // week for display. Dismissal stays per-user.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  const [row, dismissed] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT win_type, win_title, win_narrative, week_start
         FROM weekly_wins
         WHERE ${sc.whereClause} AND week_start = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(...sc.binds, weekStart)
      .first<{ win_type: string; win_title: string; win_narrative: string; week_start: string }>(),
    env.KV_CACHE.get(`win_dismissed:${user.id}:${weekStart}`),
  ]);

  // Win is computed weekly. 5min fresh + 1hr stale-while-revalidate.
  return jsonPrivate({
    win: row ? {
      winType:      row.win_type,
      winTitle:     row.win_title,
      winNarrative: row.win_narrative,
      weekStart:    row.week_start,
    } : null,
    dismissed: dismissed === "1",
  }, { maxAge: 300, staleWhileRevalidate: 3600 });
}

export async function DELETE() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  await env.KV_CACHE.put(
    `win_dismissed:${user.id}:${mondayOfThisWeek()}`,
    "1",
    { expirationTtl: WEEK_TTL_SECONDS },
  );
  return NextResponse.json({ dismissed: true });
}
