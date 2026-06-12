/**
 * POST /api/budget/copy-last-month
 *
 * Mobile parity for `copyLastMonthBudget` in app/(app)/actions.ts.
 * Copies every (category_id, amount_cents) row from the user's previous
 * month into the requested month via upsert. Returns the count copied.
 *
 * Body:
 *   { month: "YYYY-MM-01" }  — destination month
 *
 * Behaviour:
 *   - Reads in household scope (so a partner's budgets are picked up
 *     when present) — matches the Server Action.
 *   - Writes using the same simple `ON CONFLICT(user_id, category_id,
 *     month)` upsert that PUT /api/budget uses. Household-merge dedup
 *     (where two partners' previous-month rows would otherwise create
 *     duplicates) is NOT applied here — same compromise as PUT — so the
 *     route is safe for solo users and acceptable for households that
 *     don't mix manual budget edits across partners. Action callers on
 *     web continue to get the full household-dedup path.
 *   - Returns 404 with code "no_previous" when last month had no budget.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { auditAction } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { unauthorized, badRequest, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";

const log = logger.child({ module: "api.budget.copy-last-month" });

const bodySchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

interface PrevRow {
  category_id:  string;
  amount_cents: number;
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const dest = parsed.data.month;
  const [yr, mo] = dest.split("-").map(Number) as [number, number];
  const prevDate = new Date(Date.UTC(yr, mo - 2, 1));
  const prevMonth = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, "0")}-01`;

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  let prev: PrevRow[];
  try {
    const { results } = await core
      .prepare(`SELECT category_id, amount_cents FROM budgets
                WHERE ${scope.sql} AND month = ?`)
      .bind(...scope.binds, prevMonth)
      .all<PrevRow>();
    prev = results ?? [];
  } catch (err) {
    log.error("select_failed", { err });
    return serverError();
  }

  if (prev.length === 0) {
    return apiError(404, "No budget found for last month.", { code: "no_previous" });
  }

  try {
    await core.batch(
      prev.map((p) =>
        core
          .prepare(
            `INSERT INTO budgets (id, user_id, category_id, month, amount_cents)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(user_id, category_id, month) DO UPDATE SET
               amount_cents = excluded.amount_cents,
               updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(crypto.randomUUID(), user.id, p.category_id, dest, p.amount_cents),
      ),
    );
  } catch (err) {
    log.error("upsert_failed", { err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "budget.copy_last_month",
    resourceType: "budget",
    success:      true,
    metadata:     { sourceMonth: prevMonth, destMonth: dest, copied: prev.length },
  });
  await flushBookmark(core);
  return NextResponse.json({
    sourceMonth: prevMonth,
    destMonth:   dest,
    copied:      prev.length,
  });
}
