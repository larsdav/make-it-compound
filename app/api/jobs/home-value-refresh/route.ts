/**
 * POST /api/jobs/home-value-refresh
 *
 * Monthly cron-triggered sweep that re-estimates every auto-sync-enabled
 * property account (lib/home-value/refresh.ts). Runs on the MAIN worker — the
 * provider abstraction + encryption + mutation helpers all need the Next.js env
 * via getEnvAsync / process.env, which the raw consumer worker doesn't populate.
 * The consumer's monthly dispatcher invokes this over the MAIN_APP service
 * binding — same pattern as /api/jobs/reap-entitlements.
 *
 * No-op (returns enabled:false) when HOME_VALUE_ENABLED is off.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { runHomeValueRefresh, type HomeValueRefreshEnv } from "@/lib/home-value/refresh";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.home-value-refresh" });

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  const start = Date.now();
  try {
    const env = await getEnvAsync();
    const result = await runHomeValueRefresh(env as unknown as HomeValueRefreshEnv);
    return NextResponse.json({ ok: true, ...result, durationMs: Date.now() - start });
  } catch (err) {
    log.error("worker_failed", { err });
    return serverError("Worker failed");
  }
}
