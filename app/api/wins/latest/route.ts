/**
 * GET    /api/wins/latest  — fetch this week's win (or null) + dismiss state
 * DELETE /api/wins/latest  — mark this week's banner dismissed (KV-scoped)
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { mondayOfThisWeek } from "@/lib/wins/detector";

const WEEK_TTL_SECONDS = 8 * 24 * 60 * 60; // expire just past 7 days

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env       = await getEnvAsync();
  const weekStart = mondayOfThisWeek();

  const [row, dismissed] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT win_type, win_title, win_narrative, week_start
         FROM weekly_wins WHERE user_id = ? AND week_start = ? LIMIT 1`,
      )
      .bind(user.id, weekStart)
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
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  await env.KV_CACHE.put(
    `win_dismissed:${user.id}:${mondayOfThisWeek()}`,
    "1",
    { expirationTtl: WEEK_TTL_SECONDS },
  );
  return NextResponse.json({ dismissed: true });
}
