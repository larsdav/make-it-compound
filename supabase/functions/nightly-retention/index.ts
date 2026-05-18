// Supabase Edge Function — nightly-retention
//
// This file targets the Deno-based Supabase Edge runtime, not the Node TS
// project. Both tsconfig.json (`exclude: "supabase/functions"`) and
// eslint.config.mjs (`globalIgnores`) skip this directory. Type-checking
// happens at deploy via `deno check`.
//
// Runs once a day to:
//   • Archive transactions older than 24 months
//   • Archive audit_log entries older than 90 days
//   • Hard-delete audit_log_archive entries older than 7 years
//   • Hard-delete processed webhook_events older than 90 days
//   • Flag failed/unprocessed webhook_events older than 90 days for review
//
// Deployment:
//   supabase functions deploy nightly-retention --no-verify-jwt
//
// Scheduling (set up once after the first deploy):
//   In the Supabase Dashboard → Edge Functions → nightly-retention →
//   "Schedule invocations", add a cron expression like `30 3 * * *`
//   (03:30 UTC daily, just after the 03:15 partition maintenance).
//
// Auth model:
//   This function does NOT require a JWT (--no-verify-jwt) but does require
//   the caller to pass `Authorization: Bearer <RETENTION_TRIGGER_SECRET>`.
//   The function refuses everything else with 401. The secret is set via
//   `supabase secrets set RETENTION_TRIGGER_SECRET=...`.
//
//   Why this instead of just relying on Supabase's auth gate: the scheduler
//   doesn't carry a JWT either, so the cleanest path is a shared-secret
//   header that both the scheduler and any manual triggers can present.

// Deno-style URL import — resolved at runtime by the Supabase Edge runtime.
// tsconfig excludes supabase/functions/** so this file isn't part of the
// Node TS build, but VS Code's TS server still type-checks open files.
// Suppress the unresolvable-module diagnostic with @ts-expect-error so the
// IDE stays quiet without disabling type-checking entirely.
// @ts-expect-error - Deno URL import; resolves at runtime in the Supabase Edge runtime
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Deno globals — declared here so the Deno VS Code extension + the runtime
// see a typed shape.
declare const Deno: {
  env: { get(key: string): string | undefined };
  serve: (handler: (req: Request) => Promise<Response>) => void;
};

interface RetentionRow {
  task:          string;
  rows_affected: number;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req: Request): Promise<Response> => {
  // ── Auth ─────────────────────────────────────────────────────────────────
  const provided = req.headers.get("authorization");
  const expected = Deno.env.get("RETENTION_TRIGGER_SECRET");
  if (!expected) {
    return new Response("Server not configured", { status: 500 });
  }
  if (!provided || !provided.startsWith("Bearer ")) {
    // 404 not 401 — same anti-enumeration posture as /api/health
    return new Response(null, { status: 404 });
  }
  if (!constantTimeEqual(provided.slice(7), expected)) {
    return new Response(null, { status: 404 });
  }

  // ── Run ──────────────────────────────────────────────────────────────────
  const SUPABASE_URL              = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return new Response("Missing Supabase env", { status: 500 });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const startedAt = new Date().toISOString();

  try {
    // The orchestrator function does all the work in SQL — one RPC call,
    // one transaction, atomic per-task counts.
    const { data, error } = await supabase.rpc("run_retention") as unknown as {
      data:  RetentionRow[] | null;
      error: { message: string } | null;
    };

    if (error) {
      console.error("[nightly-retention] run_retention failed:", error.message);
      return Response.json(
        { ok: false, startedAt, error: "retention_failed" },
        { status: 500 }
      );
    }

    const summary = (data ?? []).reduce<Record<string, number>>((acc, row) => {
      acc[row.task] = row.rows_affected;
      return acc;
    }, {});

    console.log("[nightly-retention] ok", summary);

    return Response.json({
      ok:         true,
      startedAt,
      finishedAt: new Date().toISOString(),
      summary,
    });
  } catch (err) {
    console.error("[nightly-retention] threw:", err instanceof Error ? err.message : err);
    return Response.json(
      { ok: false, startedAt, error: "exception" },
      { status: 500 }
    );
  }
});
