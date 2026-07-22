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
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { isTransientD1Error } from "@/lib/db/session-db";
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
    // A transient D1 backend blip (e.g. "…exceeded timeout which caused object
    // to be reset") is self-healing here: the claim is a guarded CAS, an
    // orphaned 'processing' row is requeued by resetStaleExports, and the cron
    // re-drains every 5 minutes. Log it at warn (tail only, not Sentry) so it
    // doesn't page as an Issue; real failures stay at error. Mirrors
    // checkBudgetThresholds / detectSpendingAnomalies.
    if (isTransientD1Error(err)) {
      log.warn("process_exports_transient", { err });
      // 503 + code "transient" tells the consumer-cron caller to log its
      // side at warn too instead of raising a second Sentry Issue.
      return apiError(503, "Transient D1 error — retried on next drain", { code: "transient" });
    }
    log.error("process_exports_failed", { err });
    return serverError("Worker failed");
  }
}
