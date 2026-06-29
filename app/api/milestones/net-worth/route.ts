/**
 * GET    /api/milestones/net-worth  — this month's net-worth milestone (or
 *                                      null) + per-milestone dismiss state.
 * DELETE /api/milestones/net-worth?key=<key>  — mark a milestone dismissed
 *                                      (KV-scoped, keyed by milestone).
 *
 * The web dashboard seeds the banner from its server render, so this route is
 * the MOBILE mirror (+ the dismiss persistence both clients call). It reuses
 * the same household-scoped net-worth snapshot read as the dashboard, and the
 * pure detector in lib/milestones/net-worth.ts — no duplicated math.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { detectNetWorthMilestone } from "@/lib/milestones/net-worth";
import type { NetWorthMilestoneResponse } from "@/schemas/api/responses";

/** Dismiss flags persist a year — a crossed milestone never recurs, and the
 *  fixed key set is tiny, so a long expiry just keeps KV tidy. */
const DISMISS_TTL_SECONDS = 366 * 24 * 60 * 60;

function dismissKey(userId: string, milestoneKey: string): string {
  return `nw_milestone_dismissed:${userId}:${milestoneKey}`;
}

/** Resolve the current net worth + prior peak + previous snapshot for the
 *  household, reusing the dashboard's snapshot read. Shared by GET below and
 *  re-derivable wherever a milestone is needed. */
async function loadMilestone(userId: string, env: Awaited<ReturnType<typeof getEnvAsync>>) {
  const scope = await getHouseholdReadScope(userId, env);
  const nwSc = householdScopeSql(scope, "user_id");
  const { results } = await env.DB_CORE
    .prepare(
      // GROUP BY month: collapse the per-member duplicate snapshots (each
      // member writes the same household net worth under their own user_id).
      `SELECT month, net_worth_cents FROM net_worth_snapshots
       WHERE ${nwSc.whereClause}
       GROUP BY month
       ORDER BY month DESC LIMIT 24`,
    )
    .bind(...nwSc.binds)
    .all<{ month: string; net_worth_cents: number }>();

  const snaps = results ?? [];
  if (snaps.length === 0) return null;

  const currentCents = snaps[0]!.net_worth_cents;
  // Prior snapshots exclude the latest (current month). Peak + previous come
  // from the remaining rows.
  const prior = snaps.slice(1);
  const prevCents = prior[0]?.net_worth_cents ?? 0;
  const priorPeakCents = prior.reduce((mx, s) => Math.max(mx, s.net_worth_cents), 0);

  return detectNetWorthMilestone(currentCents, priorPeakCents, prevCents);
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const milestone = await loadMilestone(user.id, env);

  const dismissed = milestone
    ? (await env.KV_CACHE.get(dismissKey(user.id, milestone.key))) === "1"
    : false;

  const body: NetWorthMilestoneResponse = {
    milestone: milestone
      ? { key: milestone.key, kind: milestone.kind, amountCents: milestone.amountCents, title: milestone.title, narrative: milestone.narrative }
      : null,
    dismissed,
  };

  // Net worth changes at most daily (snapshot is upserted on dashboard load).
  // 5 min fresh + 1 hr stale-while-revalidate, matching the wins route.
  return jsonPrivate(body, { maxAge: 300, staleWhileRevalidate: 3600 });
}

export async function DELETE(req: Request) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const key = new URL(req.url).searchParams.get("key");
  if (!key) return badRequest("Missing milestone key");

  const env = await getEnvAsync();
  await env.KV_CACHE.put(dismissKey(user.id, key), "1", { expirationTtl: DISMISS_TTL_SECONDS });
  return NextResponse.json({ dismissed: true });
}
