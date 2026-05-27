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
// Bounded concurrency. hardDeleteUser touches D1 + Supabase admin + Plaid;
// going wide-open risks rate limits and worker CPU starvation. 5 at a
// time still cuts wall-clock 5× over the serial loop.
const DELETE_CONCURRENCY = 5;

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

    for (let i = 0; i < userIds.length; i += DELETE_CONCURRENCY) {
      const chunk = userIds.slice(i, i + DELETE_CONCURRENCY);
      const settled = await Promise.allSettled(chunk.map((id) => hardDeleteUser(id)));
      for (let j = 0; j < settled.length; j++) {
        const r = settled[j]!;
        const userId = chunk[j]!;
        if (r.status === "fulfilled") {
          succeeded++;
        } else {
          failed++;
          const message = r.reason instanceof Error ? r.reason.message : "unknown";
          errors.push({ userId, error: message });
          console.error(`[jobs/hard-delete] ${userId} failed:`, message);
        }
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
