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
 * Rate-limited to 5/user/hour. The score compute itself is pure DB work
 * (no AI) — the narrative is generated lazily on the next
 * /api/health-score/latest read — but the rate-limit keeps the DB fan-out
 * bounded against button-mashing.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { mondayOfWeek } from "@/lib/health-score";
import { scoreOneUser } from "@/src/workers/cron/weekly-score";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.health-score.compute" });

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
    // scoreOneUser only needs DB_CORE / DB_LEDGER / DB_AUDIT / KV_CACHE
    // (+ AI in the env shape, now unused by the score write itself).
    // CompoundEnv has all of those, narrowed cast is safe.
    await scoreOneUser(user.id, scoreDate, env as unknown as Parameters<typeof scoreOneUser>[2]);
  } catch (err) {
    log.error("compute_failed", { userId: user.id, err });
    return NextResponse.json({ error: "Could not compute score — please try again." }, { status: 500 });
  }

  void auditAction({
    userId:       user.id,
    action:       "health_score.computed",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { scoreDate, on_demand: true },
  });

  return NextResponse.json({ ok: true, scoreDate });
}
