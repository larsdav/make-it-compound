/**
 * POST /api/jobs/hard-delete
 *
 * Cron-triggered worker that hard-deletes accounts whose grace period has
 * expired. Idempotent — re-runs on the same user are no-ops.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 *
 * Suggested cadence: every 30–60 minutes. The deadline granularity is the
 * cron interval; the grace window is 7 days so minute-level precision is
 * unnecessary.
 *
 * Configure in Cloudflare:
 *   • Workers cron trigger: `0 *\/1 * * *` (top of every hour)
 *   • Action: fetch this URL with the bearer header
 *
 * Bounded via `?max=N` (default 50, cap 200) to fit the CPU budget.
 */

import { NextResponse, type NextRequest } from "next/server";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { findDueDeletions, hardDeleteUser } from "@/lib/lifecycle/deletion";

const DEFAULT_MAX = 50;
const MAX_CAP     = 200;

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    return NextResponse.json({ error: "Unauthorized", reason: auth.reason }, { status: 401 });
  }

  const maxParam = req.nextUrl.searchParams.get("max");
  const max = maxParam
    ? Math.min(Math.max(1, parseInt(maxParam, 10) || 0), MAX_CAP)
    : DEFAULT_MAX;

  const start = Date.now();

  try {
    const userIds = await findDueDeletions(max);

    let succeeded = 0;
    let failed    = 0;
    const errors: { userId: string; error: string }[] = [];

    for (const userId of userIds) {
      try {
        await hardDeleteUser(userId);
        succeeded++;
      } catch (err) {
        failed++;
        errors.push({ userId, error: err instanceof Error ? err.message : "unknown" });
        console.error(`[jobs/hard-delete] ${userId} failed:`, err instanceof Error ? err.message : err);
      }
    }

    return NextResponse.json({
      ok:        true,
      drained:   userIds.length,
      succeeded,
      failed,
      errors:    errors.slice(0, 10), // truncate to avoid huge logs
      durationMs: Date.now() - start,
    });
  } catch (err) {
    console.error("[jobs/hard-delete] worker failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Worker failed" }, { status: 500 });
  }
}
