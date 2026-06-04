/**
 * POST /api/jobs/process
 *
 * Cron-triggered worker that drains the transactions_sync_queue.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 *
 * Suggested cadence: every 1–2 minutes for low-latency syncing, or 5–10
 * minutes if Plaid traffic is light. The route bounds work-per-invocation
 * via the `max` query param (default 10) so it never exceeds the
 * Cloudflare CPU budget.
 *
 * Configure in Cloudflare:
 *   • Workers cron trigger: `*\/2 * * * *`  (every 2 min)
 *   • Action: fetch this URL with the bearer header
 *
 * The response includes counters useful for logging / external monitoring.
 */

import { NextResponse, type NextRequest } from "next/server";
import { processQueue, DEFAULT_MAX_JOBS_PER_RUN } from "@/lib/queue/worker";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.process" });

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  // Cap the per-invocation work so a runaway job doesn't blow the CPU budget.
  const maxParam = req.nextUrl.searchParams.get("max");
  const maxJobs  = maxParam ? Math.min(Math.max(1, parseInt(maxParam, 10) || 0), 50) : DEFAULT_MAX_JOBS_PER_RUN;

  try {
    const result = await processQueue(maxJobs);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    log.error("worker_failed", { err });
    return serverError("Worker failed");
  }
}
