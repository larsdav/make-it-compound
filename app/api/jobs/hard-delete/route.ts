/**
 * POST /api/jobs/hard-delete
 *
 * Cron-triggered worker that hard-deletes accounts whose grace period has
 * expired. Each due user is dispatched as one AccountDeletionWorkflow
 * instance — the workflow runs on the consumer worker and drives the
 * deletion steps with durable per-step retry. This route just enqueues.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 *
 * Suggested cadence: every 30–60 minutes. Deadline granularity is the cron
 * interval; the grace window is 7 days so minute-level precision is
 * unnecessary.
 *
 * Bounded via `?max=N` (default 50, cap 200).
 *
 * Idempotency: workflow instance id is stable per (user, day). The hourly
 * cron's repeated create() calls for the same user dedupe — a duplicate id
 * throws a `Workflow already running` error which we treat as success.
 */

import { NextResponse, type NextRequest } from "next/server";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { findDueDeletions } from "@/lib/lifecycle/deletion";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.hard-delete" });

const DEFAULT_MAX = 50;
const MAX_CAP     = 200;

function instanceIdFor(userId: string, now: Date): string {
  const ymd = now.toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
  return `acct-del-${userId}-${ymd}`;
}

function isAlreadyExistsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /already.?exists|duplicate|instance.*exists/i.test(msg);
}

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

  const start = Date.now();

  try {
    const env     = await getEnvAsync();
    const userIds = await findDueDeletions(max);
    const now     = new Date();

    let enqueued    = 0;
    let alreadyOpen = 0;
    let failed      = 0;
    const errors: { userId: string; error: string }[] = [];

    for (const userId of userIds) {
      const id = instanceIdFor(userId, now);
      try {
        await env.WORKFLOW_ACCOUNT_DELETION.create({ id, params: { userId } });
        enqueued++;
      } catch (err) {
        if (isAlreadyExistsError(err)) {
          alreadyOpen++;
          continue;
        }
        failed++;
        const message = err instanceof Error ? err.message : "unknown";
        errors.push({ userId, error: message });
        log.error("enqueue_failed", { userId, err: message });
      }
    }

    return NextResponse.json({
      ok:           true,
      drained:      userIds.length,
      enqueued,
      alreadyOpen,
      failed,
      errors:       errors.slice(0, 10),
      durationMs:   Date.now() - start,
    });
  } catch (err) {
    log.error("worker_failed", { err });
    return serverError("Worker failed");
  }
}
