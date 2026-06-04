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
import { dbUpsertNetWorthSnapshot } from "@/lib/mutations";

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
