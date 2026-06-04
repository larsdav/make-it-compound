/**
 * POST /api/jobs/reconcile
 *
 * Cron-triggered reconciliation pass:
 *   1. Enqueues sync for items that have gone too long without a successful sync
 *   2. Resets jobs that are stuck in 'processing' (presumed crashed)
 *   3. Re-enqueues webhook events that arrived but never made it onto the queue
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 *
 * Suggested cadence: every 15–30 minutes.
 *
 * Configure in Cloudflare:
 *   • Workers cron trigger: `*\/15 * * * *`  (every 15 min)
 *   • Action: fetch this URL with the bearer header
 */

import { NextResponse, type NextRequest } from "next/server";
import { runReconciliation } from "@/lib/queue/reconciliation";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.reconcile" });

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  try {
    const result = await runReconciliation();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    log.error("reconciliation_failed", { err });
    return serverError("Reconciliation failed");
  }
}
