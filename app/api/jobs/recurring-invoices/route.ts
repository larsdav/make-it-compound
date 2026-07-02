/**
 * POST /api/jobs/recurring-invoices
 *
 * Daily cron-triggered generator for coach recurring-retainer invoices (v1
 * track-only). Walks every active (coach, client, recurring service) series
 * whose most recent invoice is at least one interval old and clones the next
 * `sent` invoice + fires the reminder. Idempotent by construction for a
 * single serialized run (the chain anchors on the last invoice's issued_at —
 * see lib/coach/payments-recurring) — AND, since the 2026-07-01 audit
 * (COACH-1/WORK-1), hardened against the two cases the anchor alone can't
 * cover: a KV advisory run-lock guards against two overlapping runs (cron
 * double-fire, or a manual trigger racing the cron) both issuing off the same
 * anchor, and an orphan-draft resume retries sending a prior run's
 * send-failed draft instead of cloning a duplicate on top of it.
 *
 * Runs on the MAIN worker because the generator uses getEnvAsync + the shared
 * lib/mutations/coach-payments helpers (notify/email). The consumer's daily
 * 09:00 cron invokes this over the MAIN_APP service binding — same pattern as
 * /api/jobs/reconcile-seats and /api/jobs/reap-entitlements.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { runRecurringInvoiceGenerator } from "@/lib/coach/payments-recurring";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.recurring-invoices" });

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  const start = Date.now();
  try {
    const result = await runRecurringInvoiceGenerator();
    return NextResponse.json({ ok: true, ...result, durationMs: Date.now() - start });
  } catch (err) {
    log.error("recurring_invoices_worker_failed", { err });
    return serverError("Worker failed");
  }
}
