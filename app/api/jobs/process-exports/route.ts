/**
 * POST /api/jobs/process-exports
 *
 * Cron-triggered worker that drains the data_exports queue. Each export is
 * generated, emailed, and marked complete; transient failures are retried up
 * to MAX_EXPORT_ATTEMPTS before being dead-lettered.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 *
 * Suggested cadence: every 2–5 minutes. Exports are user-visible so they
 * shouldn't sit pending for long, but they're not as latency-sensitive as
 * Plaid syncs.
 *
 * Configure in Cloudflare:
 *   • Workers cron trigger: `*\/5 * * * *`
 */

import { NextResponse, type NextRequest } from "next/server";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { processNextExport } from "@/lib/lifecycle/data-export";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.process-exports" });

const DEFAULT_MAX = 5;
const MAX_CAP     = 20;

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  const maxParam = req.nextUrl.searchParams.get("max");
  const max = maxParam
    ? Math.min(Math.max(1, parseInt(maxParam, 10) || 0), MAX_CAP)
    : DEFAULT_MAX;

  try {
    const result = await processNextExport(max);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    log.error("process_exports_failed", { err });
    return serverError("Worker failed");
  }
}
