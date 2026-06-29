/**
 * POST /api/net-worth/snapshot
 *
 * Mobile parity for `upsertNetWorthSnapshot` in app/(app)/actions.ts.
 * Records the caller's current net worth into `net_worth_snapshots`
 * for the current month, replacing any existing row for the same
 * (user_id, month) via ON CONFLICT DO UPDATE.
 *
 * Web computes this on dashboard render fire-and-forget. Mobile doesn't
 * have a single dashboard equivalent that always loads on cold start —
 * the app calls this explicitly on dashboard pull-to-refresh and at most
 * once per app launch.
 *
 * Body:
 *   {
 *     netWorthCents: int (-1e11 ... 1e11),
 *     assetsCents:   int (0 ... 1e11),
 *     debtsCents:    int (0 ... 1e11),
 *   }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { dbUpsertNetWorthSnapshot } from "@/lib/mutations";
import type { NetWorthSnapshotsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.net-worth.snapshot" });

const bodySchema = z.object({
  netWorthCents: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00),
  assetsCents:   z.number().int().min(0).max(1_000_000_000_00),
  debtsCents:    z.number().int().min(0).max(1_000_000_000_00),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { netWorthCents, assetsCents, debtsCents } = parsed.data;

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);

  let month: string;
  try {
    month = await dbUpsertNetWorthSnapshot(core, user.id, {
      netWorthCents,
      assetsCents,
      debtsCents,
    });
  } catch (err) {
    log.error("insert_failed", { userId: user.id, err });
    return serverError();
  }

  await flushBookmark(core);
  return NextResponse.json({ month });
}

/**
 * GET — the caller's two most recent monthly snapshots, so clients can show
 * a "vs last month" trend next to the live net-worth number. `current` is
 * null until this month's snapshot has been recorded (mobile POSTs one on
 * launch / pull-to-refresh; web does it fire-and-forget on dashboard render).
 *
 * `?history=N` (1–24) additionally returns the last N monthly snapshots
 * (oldest→newest) — the mobile net-worth screen's trend list. Omitted =
 * no `history` key, so the dashboard's lean two-row read is unchanged.
 */
export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const historyParam = req.nextUrl.searchParams.get("history");
  const historyMonths = historyParam
    ? Math.min(Math.max(Number.parseInt(historyParam, 10) || 0, 0), 24)
    : 0;

  const env = await getEnvAsync();
  try {
    // Household-scoped + deduped per month — matches the web dashboard/milestone
    // reads (each member writes the same household net worth under their own
    // user_id; a single-user read here showed a partner a different history).
    const scope = await getHouseholdReadScope(user.id, env);
    const nwSc = householdScopeSql(scope, "user_id");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT month, net_worth_cents FROM net_worth_snapshots
         WHERE ${nwSc.whereClause}
         GROUP BY month ORDER BY month DESC LIMIT ?`,
      )
      .bind(...nwSc.binds, Math.max(2, historyMonths))
      .all<{ month: string; net_worth_cents: number }>();
    const rows = results ?? [];

    const now = new Date();
    const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const toEntry = (r: { month: string; net_worth_cents: number } | undefined) =>
      r ? { month: r.month, netWorthCents: r.net_worth_cents } : null;

    // If the newest row isn't this calendar month it's "previous", not
    // "current" — the client hasn't snapshotted yet this month.
    const newestIsCurrent = rows[0]?.month === thisMonth;
    const body = {
      current:  newestIsCurrent ? toEntry(rows[0]) : null,
      previous: newestIsCurrent ? toEntry(rows[1]) : toEntry(rows[0]),
      ...(historyMonths > 0
        ? {
            history: rows
              .slice(0, historyMonths)
              .reverse()
              .map((r) => ({ month: r.month, netWorthCents: r.net_worth_cents })),
          }
        : {}),
    } satisfies NetWorthSnapshotsResponse;
    return NextResponse.json(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
