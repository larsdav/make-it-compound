/**
 * POST /api/health-score/compute
 *
 * On-demand compute of the current week's Budget Health Score for the
 * authenticated user. Runs the same `scoreOneUser` logic the weekly cron
 * uses, so the inputs and components match exactly.
 *
 * Why this exists: the cron fires Mondays at 09:00 UTC. A user who signed
 * up after Monday morning, or whose first eligible Monday hadn't passed
 * yet, would see the "first score lands next Monday" empty state for up
 * to seven days. This route lets the dashboard surface a "Calculate now"
 * button that resolves that gap.
 *
 * Rate-limited to 5/user/hour — score compute hits the AI binding for the
 * narrative which is the expensive part.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { mondayOfWeek } from "@/lib/health-score";
import { scoreOneUser } from "@/src/workers/cron/weekly-score";
import { auditAction } from "@/lib/audit";

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const limit = rateLimit(`health-score-compute:${user.id}`, 5, 60 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json({ error: "Too many requests — try again in an hour." }, { status: 429 });
  }

  const env = await getEnvAsync();
  const scoreDate = mondayOfWeek();

  try {
    // scoreOneUser only needs DB_CORE / DB_LEDGER / DB_AUDIT / AI / KV_CACHE.
    // CompoundEnv has all of those, narrowed cast is safe.
    await scoreOneUser(user.id, scoreDate, env as unknown as Parameters<typeof scoreOneUser>[2]);
  } catch (err) {
    console.error("[health-score/compute] failed for", user.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not compute score — please try again." }, { status: 500 });
  }

  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",  // reusing closest existing audit action; safe noop label
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { kind: "health_score_compute", scoreDate },
  });

  return NextResponse.json({ ok: true, scoreDate });
}
